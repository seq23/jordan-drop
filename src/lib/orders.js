// The order record: paid only on Stripe's word, dates that follow the FTC Mail Order Rule
// (16 CFR 435), and refunds that go through Stripe or do not happen.
import { all, one, run, now, DAY } from './core.js';
import { randomHex } from './security.js';
import { stripeCall } from './stripe.js';

export const SHIPPABLE = ['new', 'sent']; // paid and not yet shipped

export async function createPending(env, priced, { friend = false, test = true } = {}) {
  const token = randomHex(16);
  const t = now();
  const meta = await run(env, `INSERT INTO orders (token,status,items,subtotal_cents,shipping_cents,total_cents,friend,test,created_at,updated_at)
    VALUES (?1,'pending',?2,?3,?4,?5,?6,?7,?8,?8)`, token, JSON.stringify(priced.lines), priced.subtotal, priced.shipping, priced.total, friend ? 1 : 0, test ? 1 : 0, t);
  return { id: meta.last_row_id, token };
}

export const promisedBy = (paidAt, lines) => paidAt + Math.max(1, ...lines.map((l) => Number(l.ship_days_max) || 0)) * DAY;

export const addressText = (a) => (a ? [a.line1, a.line2, [a.city, a.state].filter(Boolean).join(', ') + ' ' + (a.postal_code || '')].filter((x) => x && x.trim()).join('\n') : '');

// Called by both the webhook and the thank-you page, in any order and any number of times.
export async function markPaid(env, session, at = now()) {
  if (!session?.id) return { result: 'unknown' };
  const order = await one(env, 'SELECT * FROM orders WHERE stripe_session_id = ?1', session.id);
  if (!order) return { result: 'unknown' };
  if (order.paid_at) return { result: 'already', order };
  if (session.payment_status !== 'paid') return { result: 'unpaid', order };
  const ship = session.collected_information?.shipping_details || session.shipping_details || {};
  const cust = session.customer_details || {};
  const lines = JSON.parse(order.items);
  const issue = session.amount_total === order.total_cents && (session.currency || 'usd') === 'usd'
    ? '' : `Stripe charged a different amount (${session.amount_total}) than the order (${order.total_cents}). Check before shipping.`;
  const meta = await run(env, `UPDATE orders SET status='new', paid_at=?2, updated_at=?2, email=?3, name=?4, phone=?5, address=?6, payment_intent=?7, promised_by=?8, issue=?9
    WHERE stripe_session_id=?1 AND paid_at IS NULL`,
  session.id, at, cust.email || '', ship.name || cust.name || '', cust.phone || '', addressText(ship.address || cust.address),
  typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id || '', promisedBy(at, lines), issue);
  if (!meta.changes) return { result: 'already', order };
  return { result: issue ? 'mismatch' : 'paid', order: await one(env, 'SELECT * FROM orders WHERE id = ?1', order.id) };
}

export const dueBy = (o) => o.revised_by || o.promised_by;
export const isLate = (o, at = now()) => SHIPPABLE.includes(o.status) && !!dueBy(o) && at >= dueBy(o) - 2 * DAY;
// A second delay, or one past 30 days, needs the buyer's yes. Silence then means cancel and refund.
export const cancelBy = (o) => o.delay_deadline || o.promised_by;
export const mustCancel = (o, at = now()) => SHIPPABLE.includes(o.status) && (o.delay_reply === 'cancel' || (!!o.delay_needs_consent && o.delay_reply !== 'keep' && at >= cancelBy(o)));

// She already told the buyer a new date and that day is over. The law now wants the money back unless it shipped.
export const missedNewDate = (o, at = now()) => SHIPPABLE.includes(o.status) && o.delay_count >= 1 && !!o.revised_by && at >= o.revised_by;

export async function delayOrder(env, order, revisedBy, at = now()) {
  if (!SHIPPABLE.includes(order.status)) return { ok: false, error: 'Only a paid order that has not shipped can be delayed.' };
  if (mustCancel(order, at)) return { ok: false, error: 'This order has to be refunded now. A new date cannot change that.' };
  if (missedNewDate(order, at)) return { ok: false, error: 'The new date already passed. If it shipped, tap that. If not, send her money back.' };
  if (!(revisedBy > dueBy(order)) || !(revisedBy > at)) return { ok: false, error: 'Pick a new date after the date the buyer already has.' };
  const needs = revisedBy - order.promised_by > 30 * DAY || order.delay_count >= 1;
  // An older note still waiting for her yes keeps its earlier date: a new note must not buy more time.
  const deadline = order.delay_needs_consent && order.delay_reply !== 'keep' ? cancelBy(order) : dueBy(order);
  await run(env, `UPDATE orders SET revised_by=?2, delay_notice_at=?3, delay_count=delay_count+1, delay_needs_consent=?4, delay_reply='', delay_deadline=?5, updated_at=?3 WHERE id=?1`,
    order.id, revisedBy, at, needs ? 1 : 0, deadline);
  return { ok: true, needsConsent: needs, order: await one(env, 'SELECT * FROM orders WHERE id = ?1', order.id) };
}

export async function delayReply(env, order, reply) {
  if (!SHIPPABLE.includes(order.status) || !order.delay_notice_at || !['keep', 'cancel'].includes(reply)) return false;
  if (reply === 'keep' && mustCancel(order)) return false;
  await run(env, 'UPDATE orders SET delay_reply=?2, updated_at=?3 WHERE id=?1', order.id, reply, now());
  return true;
}

export async function refundOrder(env, order) {
  if (!order.paid_at || order.status === 'refunded') return { ok: false, error: 'There is nothing to refund on this order.' };
  if (!order.payment_intent) return { ok: false, error: 'No Stripe payment is linked to this order. Refund it in your Stripe dashboard.' };
  const r = await stripeCall(env, 'POST', '/refunds', { payment_intent: order.payment_intent }, { idempotencyKey: `refund-${order.id}-${order.token}` });
  if (!r.ok) return { ok: false, error: `Not refunded. ${r.error}` };
  if (!['succeeded', 'pending'].includes(r.data.status)) return { ok: false, error: `Not refunded. Stripe answered "${r.data.status}".` };
  await run(env, "UPDATE orders SET status='refunded', updated_at=?2 WHERE id=?1", order.id, now());
  return { ok: true };
}

// Run on a timer. An order the buyer canceled, or never said yes to, is refunded without anyone tapping.
export const REFUNDS_PER_RUN = 5;
export async function autoRefund(env, at = now()) {
  const open = await all(env, "SELECT * FROM orders WHERE paid_at IS NOT NULL AND status IN ('new','sent') AND delay_notice_at IS NOT NULL LIMIT 200");
  const done = [];
  // A few each run: the free plan caps the calls one run may make, and the next hour takes the rest.
  for (const order of open.filter((o) => mustCancel(o, at)).slice(0, REFUNDS_PER_RUN)) done.push({ order, ...(await refundOrder(env, order)) });
  return done;
}

const NEXT = { new: ['sent', 'shipped'], sent: ['shipped'], shipped: ['delivered'] };
export async function advance(env, order, status, { tracking, supplierRef } = {}) {
  if (!(NEXT[order.status] || []).includes(status)) return false;
  await run(env, `UPDATE orders SET status=?2, tracking=COALESCE(?3,tracking), supplier_ref=COALESCE(?4,supplier_ref), updated_at=?5,
    delivered_at=CASE WHEN ?2='delivered' THEN ?5 ELSE delivered_at END WHERE id=?1`,
    order.id, status, tracking || null, supplierRef || null, now());
  return true;
}

export const getOrder = (env, id) => one(env, 'SELECT * FROM orders WHERE id = ?1', Number(id) || 0);
export const paidOrders = (env) => all(env, 'SELECT * FROM orders WHERE paid_at IS NOT NULL ORDER BY paid_at DESC LIMIT 500');
