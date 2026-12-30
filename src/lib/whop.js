// Her Whop account, with her own key: put a box there, start a monthly Drop Club, bring paid
// sales back into Orders, and give Whop the tracking number. Every answer here is Whop's own;
// anything else (no answer, an error, a shape we do not know) is a failure, never a success.
// Whop API v1, version date 2026-12-23 (https://docs.whop.com).
import { one, all, run, ask, lines, now, DAY, getSetting, setSetting, clip } from './core.js';
import { readSecret, saveSecret, forgetSecret, randomHex, sha256, safeEqual } from './security.js';
import { addressText, promisedBy } from './orders.js';
import { CANCEL_WITH_SUPPLIER } from './shopify.js';

const API = 'https://api.whop.com/api/v1';
export const VERSION = '2026-12-23';
const FIRST = 40; // payments read per check
const ADD = 6; // one Worker run may make 50 database calls; the next run takes the next ones
const RECHECK = 4; // saved sales looked at again each run, the longest unread first
const UNKNOWN_SHIP_DAYS = 30;

const no = (say) => ({ ok: false, say });
const cents = (money) => Math.round(Number(money?.amount ?? money) * 100) || 0;

export const PART_REFUND = 'Some of this money was given back in Whop. Check what you still need to send.';
export const DISPUTED = 'Your buyer is asking their bank for this money back. Answer it in Whop.';
export const NO_ADDRESS = 'Whop sent no address for this one. Find it in Whop before you send it to your supplier.';
const DISPUTE = ['dispute_needs_response', 'dispute_warning_needs_response', 'resolution_needs_response', 'dispute_under_review',
  'dispute_warning_under_review', 'resolution_under_review', 'dispute_warning', 'open_dispute', 'open_resolution'];
const REFUNDED = ['refunded', 'auto_refunded', 'dispute_lost', 'resolution_lost'];

export async function connection(env) {
  const key = await readSecret(env, 'whop_key');
  return key ? { key } : null;
}

async function call(key, path, { method = 'GET', body, once } = {}) {
  const r = await ask(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, 'api-version-date': VERSION, ...(body ? { 'content-type': 'application/json' } : {}), ...(once ? { 'idempotency-key': once } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const bad = (why) => ({ ok: false, status: r.status, why });
  if (r.status === 0 || r.status >= 500) return bad('We could not reach Whop. Try again in a few minutes.');
  if (r.status === 429) return bad('Whop is busy. Try again in a few minutes.');
  if (r.status === 401) return bad('Whop did not take your key. Test it on the Set up page.');
  if (r.status === 403) return bad('Your Whop key may not do that. Make a new "Admin" key, paste it on Set up, and try again.');
  if (r.status < 200 || r.status > 299) return bad(clip(`Whop said no. ${r.data?.error?.message || r.data?.message || ''}`, 200));
  if (!r.data) return bad('Whop sent an answer we could not read.');
  return { ok: true, status: r.status, data: r.data };
}

async function open(env) {
  let c;
  try { c = await connection(env); } catch { return { ok: false, why: 'The saved Whop key can not be read. Paste it again on Set up.' }; }
  if (!c) return { ok: false, off: true, why: 'Connect Whop on the Set up page first.' };
  return { ok: true, call: (path, opts) => call(c.key, path, opts) };
}

// The same press sent twice (a double tap, a slow phone) makes one thing on Whop, not two.
const onceKey = async (kind, who, body) => `jd-${kind}-${who}-${(await sha256(JSON.stringify(body))).slice(0, 32)}`;

// ---------- a box for sale on Whop ----------

function description(p) {
  const inside = lines(p.inside);
  return clip([
    p.description,
    inside.length ? `What is inside:\n${inside.map((l) => `- ${l}`).join('\n')}` : '',
    p.who_for ? `Who it is for: ${p.who_for}` : '',
    p.skin_notes ? `Shades and skin tones: ${p.skin_notes}` : '',
    `US shipping takes ${p.ship_days_min} to ${p.ship_days_max} days.`,
  ].filter(Boolean).join('\n\n'), 1500);
}

// Whop keeps its own copy of her photo: ask for a place, send the bytes, then wait until
// Whop says it is ready. A photo that fails never stops the box from being listed.
async function photo(env, s, p) {
  if (!p.image || p.image.startsWith('/art/')) return {};
  let kept = null;
  try { kept = JSON.parse(p.whop_file || 'null'); } catch { /* send it again */ }
  if (kept?.image !== p.image) {
    const file = await env.MEDIA?.get(p.image.replace(/^\/img\//, ''));
    if (!file) return { bad: true };
    const bytes = await new Response(file.body).arrayBuffer();
    const name = p.image.split('/').pop();
    const made = await s.call('/files', { method: 'POST', body: { filename: name, visibility: 'public' }, once: await onceKey('file', p.id, [p.image, Math.floor(now() / DAY)]) });
    if (!made.ok || !made.data.id || !made.data.upload_url) return { bad: true };
    const put = await ask(made.data.upload_url, { method: 'PUT', headers: made.data.upload_headers || {}, body: bytes });
    if (put.status < 200 || put.status > 299) return { bad: true };
    kept = { image: p.image, id: made.data.id };
    await run(env, 'UPDATE products SET whop_file = ?2 WHERE id = ?1', p.id, JSON.stringify(kept));
  }
  const f = await s.call(`/files/${kept.id}`);
  if (f.ok && f.data.upload_status === 'ready') return { id: kept.id };
  if (f.ok && f.data.upload_status === 'failed') {
    await run(env, 'UPDATE products SET whop_file = ?2 WHERE id = ?1', p.id, '');
    return { bad: true };
  }
  return { wait: true };
}

export async function publishToWhop(env, p) {
  if (!p || p.status !== 'live' || p.is_sample) return no('Only a box that is live on your shop, and not an example, can go to Whop.');
  if (p.price_cents < 100) return no('Whop needs a price of at least $1.00.');
  const s = await open(env);
  if (!s.ok) return no(s.why);

  let productId = p.whop_id || '';
  let variantId = p.whop_variant_id || '';
  if (productId) {
    const there = await s.call(`/products/${productId}`);
    if (there.status === 404) { productId = ''; variantId = ''; }
    else if (!there.ok) return no(there.why);
  }

  const picture = await photo(env, s, p);
  const product = {
    title: clip(p.name, 80), description: description(p), visibility: 'visible', headline: clip(p.tagline, 80),
    ...(picture.id ? { gallery_images: [{ id: picture.id }] } : {}),
  };
  if (productId) {
    const changed = await s.call(`/products/${productId}`, { method: 'PATCH', body: product });
    if (!changed.ok) return no(changed.why);
  } else {
    const body = { ...product, collect_shipping_address: true };
    const made = await s.call('/products', { method: 'POST', body, once: await onceKey('product', `${p.id}-${p.whop_id || 'new'}`, body) });
    if (!made.ok || !made.data.id) return no(made.why || 'Whop did not make the product.');
    productId = made.data.id;
    // Saved at once, so a failure below never makes a second product on the next press.
    await run(env, "UPDATE products SET whop_id = ?2, whop_variant_id = '', whop_url = '' WHERE id = ?1", p.id, productId);
    variantId = '';
  }

  const terms = {
    initial_price: p.price_cents / 100, currency: 'usd', visibility: 'visible', release_method: 'buy_now', title: 'One box',
    // Sold out here is sold out on Whop after the next press.
    ...(p.in_stock === 0 ? { unlimited_stock: false, stock: 0 } : { unlimited_stock: true }),
  };
  let variant = variantId ? await s.call(`/variants/${variantId}`, { method: 'PATCH', body: terms }) : null;
  if (!variant || variant.status === 404) {
    const body = { ...terms, product_id: productId, billing_type: 'one_time' };
    variant = await s.call('/variants', { method: 'POST', body, once: await onceKey('price', `${p.id}-${variantId || 'new'}`, body) });
  }
  if (!variant.ok || !variant.data.id) return no(`The box is on Whop, but its price did not save. ${variant.why || ''} Press the button again.`);
  const link = String(variant.data.purchase_url || '');
  const url = link.startsWith('/') ? `https://whop.com${link}` : link;
  await run(env, 'UPDATE products SET whop_variant_id = ?2, whop_url = ?3 WHERE id = ?1', p.id, variant.data.id, url);

  const done = p.in_stock === 0 ? 'Saved on Whop as sold out.' : 'It is for sale on Whop.';
  if (picture.wait) return { ok: true, say: `${done} Whop is still loading your photo. Press the button again in a minute to add it.` };
  if (picture.bad) return { ok: true, say: `${done} Your photo did not go over. Add it inside Whop.` };
  return { ok: true, say: done };
}

// ---------- the Drop Club ----------

export async function readClub(env) {
  try { return JSON.parse((await getSetting(env, 'whop_club')) || 'null'); } catch { return null; }
}

export async function createClub(env, typed, shop) {
  const s = await open(env);
  if (!s.ok) return no(s.why);
  const price = Math.round(Number(String(typed || '').replace(/[$,\s]/g, '')) * 100);
  if (!(price >= 100 && price <= 50000)) return no('Type a monthly price from $1 to $500.');
  let kept = await readClub(env);
  const old = kept?.product_id || 'new';
  if (kept) {
    const there = await s.call(`/products/${kept.product_id}`);
    if (there.status === 404) kept = null;
    else if (!there.ok) return no(there.why);
    else if (kept.url) return no('You already have a Drop Club on Whop. Change or stop it in Whop.');
  }
  if (!kept) {
    const body = {
      title: clip(`${shop} Drop Club`, 80), visibility: 'visible',
      description: 'Hear about new drops first. Paid every 30 days. You can cancel in Whop.',
    };
    const made = await s.call('/products', { method: 'POST', body, once: await onceKey('club', old, body) });
    if (!made.ok || !made.data.id) return no(made.why || 'Whop did not make the club.');
    kept = { product_id: made.data.id };
    await setSetting(env, 'whop_club', JSON.stringify(kept));
  }
  const body = {
    product_id: kept.product_id, billing_type: 'renewal', billing_period: 30, initial_price: price / 100, renewal_price: price / 100,
    currency: 'usd', unlimited_stock: true, visibility: 'visible', release_method: 'buy_now', title: 'Every 30 days',
  };
  const plan = await s.call('/variants', { method: 'POST', body, once: await onceKey('club-price', kept.product_id, body) });
  if (!plan.ok || !plan.data.id) return no(`The club is made, but its price did not save. ${plan.why || ''} Press the button again.`);
  const link = String(plan.data.purchase_url || '');
  await setSetting(env, 'whop_club', JSON.stringify({ ...kept, variant_id: plan.data.id, price_cents: price, url: link.startsWith('/') ? `https://whop.com${link}` : link }));
  return { ok: true, say: 'Your Drop Club is on Whop. Share its link.' };
}

// How many are paying for the club now. null means Whop did not say, which is not zero.
export async function clubMembers(env, club) {
  const s = await open(env);
  if (!s.ok || !club?.url) return null;
  const q = new URLSearchParams({ product_ids: club.product_id, first: '0', include_total_count: 'true' });
  for (const st of ['active', 'trialing', 'canceling']) q.append('statuses', st);
  const r = await s.call(`/memberships?${q}`);
  const n = r.ok ? r.data.page_info?.total_count : null;
  return Number.isInteger(n) ? n : null;
}

// ---------- sales ----------

async function boxes(env) {
  const rows = await all(env, "SELECT id, slug, name, price_cents, cost_cents, ship_days_min, ship_days_max, whop_id, whop_variant_id FROM products WHERE whop_id != ''");
  return new Map(rows.flatMap((p) => [[p.whop_id, p], ...(p.whop_variant_id ? [[p.whop_variant_id, p]] : [])]));
}

const lookups = async (env) => ({ ours: await boxes(env), club: await readClub(env) });

// One Whop payment into Orders. `have` is the saved row, or null when the caller knows there is none.
export async function saveWhopOrder(env, pay, { at = now(), ours, club, have } = {}) {
  if (!pay?.id) return { result: 'skipped' };
  if (have === undefined) have = await one(env, "SELECT * FROM orders WHERE source = 'whop' AND external_id = ?1", pay.id);
  const sub = pay.substatus || '';
  const gone = REFUNDED.includes(sub) ? 'refunded' : (sub === 'canceled' || pay.status === 'void') ? 'canceled' : '';
  const back = cents(pay.refunded_amount);
  const part = sub === 'partially_refunded';
  const total = Math.max(0, cents(pay.total) - (part ? back : 0));
  const isClub = !!club?.product_id && pay.product_id === club.product_id;

  const a = pay.shipping_address || {};
  const address = a.line1
    ? [addressText(a), a.country && a.country !== 'US' ? a.country : ''].filter(Boolean).join('\n') : '';
  const sold = pay.line_items?.length ? pay.line_items
    : [{ product_id: pay.product_id, variant_id: pay.variant_id, quantity: 1 }];
  const items = isClub
    ? [{ id: 0, qty: 1, name: 'Drop Club, one month', slug: '', price_cents: cents(pay.total), cost_cents: 0, ship_days_min: 0, ship_days_max: 0, club: true }]
    : sold.map((l) => {
      const p = ours.get(l.variant_id) || ours.get(l.product_id);
      const qty = Math.max(1, Number(l.quantity) || 1);
      const sum = cents(l.subtotal);
      return {
        id: p?.id || 0, qty, name: clip(p?.name || l.product_title || l.label || 'Whop sale', 200), slug: p?.slug || '',
        price_cents: sum ? Math.round(sum / qty) : p?.price_cents ?? Math.round(cents(pay.total) / qty),
        cost_cents: p?.cost_cents || 0, ship_days_min: p?.ship_days_min ?? UNKNOWN_SHIP_DAYS, ship_days_max: p?.ship_days_max ?? UNKNOWN_SHIP_DAYS,
        ...(p ? {} : { cost_unknown: true }), line: l.id || '',
      };
    });
  const shipped = !isClub && !!pay.line_items?.length && pay.line_items.every((l) => Number(l.shipped_quantity) >= Number(l.quantity) && Number(l.quantity) > 0);

  if (!have) {
    if (pay.status !== 'paid' || gone) return { result: 'skipped' };
    if (String(pay.total?.currency || pay.currency || '').toLowerCase() !== 'usd') return { result: 'not_usd' };
    const paid = Date.parse(pay.paid_at || pay.created_at) || at;
    const status = isClub ? 'delivered' : shipped ? 'shipped' : 'new';
    const issue = DISPUTE.includes(sub) ? DISPUTED : part ? PART_REFUND : !address && status === 'new' ? NO_ADDRESS : '';
    const meta = await run(env, `INSERT OR IGNORE INTO orders (token, status, email, name, phone, address, items, subtotal_cents, shipping_cents, total_cents, paid_at, promised_by, test, source, external_id, issue, created_at, updated_at)
      VALUES (?1,?2,?3,?4,?5,?6,?7,?8,0,?9,?10,?11,0,'whop',?12,?13,?14,?15)`,
    randomHex(16), status, pay.customer_email || '', a.name || pay.user?.name || pay.user?.username || '', pay.customer_phone || '', address,
    JSON.stringify(items), cents(pay.subtotal) || total, total, paid, promisedBy(paid, items), pay.id, issue, Date.parse(pay.created_at) || at, at);
    return { result: meta.changes ? 'added' : 'same' };
  }

  if (['refunded', 'canceled'].includes(have.status)) return { result: 'same' };
  const open_ = ['new', 'sent'].includes(have.status);
  const status = gone || (shipped && open_ ? 'shipped' : have.status);
  // Notes Whop put there follow Whop; anything else written on the order stays.
  const ours_ = ['', PART_REFUND, DISPUTED, NO_ADDRESS].includes(have.issue || '');
  let issue = have.issue || '';
  if (gone && have.status === 'sent') issue = CANCEL_WITH_SUPPLIER;
  else if (ours_) issue = DISPUTE.includes(sub) ? DISPUTED : part ? PART_REFUND : !address && !have.address && status === 'new' ? NO_ADDRESS : '';
  const money = gone ? have.total_cents : total;
  if (status === have.status && issue === (have.issue || '') && money === have.total_cents && (!address || address === have.address)) return { result: 'same' };
  await run(env, 'UPDATE orders SET status = ?2, issue = ?3, name = ?4, phone = ?5, address = ?6, total_cents = ?7, updated_at = ?8 WHERE id = ?1',
    have.id, status, issue, (open_ && a.name) || have.name, (open_ && pay.customer_phone) || have.phone, (open_ && address) || have.address, money, at);
  return { result: 'updated' };
}

// The backup for the instant alerts: new paid sales, then a second look at a few saved ones
// (a refund, a dispute or a shipment made inside Whop).
export async function pullWhop(env, at = now()) {
  const note = async (ok, say) => {
    await setSetting(env, 'whop_sync', JSON.stringify({ at, ok, say }));
    return { ok, say };
  };
  const s = await open(env);
  if (s.off) return { ok: true, off: true };
  if (!s.ok) return note(false, s.why);

  const since = Number(await getSetting(env, 'whop_since')) || at - 60 * DAY;
  let page = null;
  try { page = JSON.parse((await getSetting(env, 'whop_page')) || 'null'); } catch { /* start over */ }
  const started = page?.started || at;
  const q = new URLSearchParams({ first: String(FIRST), order: 'created_at', direction: 'asc', created_after: new Date(since).toISOString(), statuses: 'paid' });
  if (page?.after) q.set('after', page.after);
  const r = await s.call(`/payments?${q}`);
  if (!r.ok || !Array.isArray(r.data.data)) return note(false, r.why || 'Whop sent an answer we could not read.');

  const list = r.data.data.filter((x) => x?.id);
  const saved = list.length
    ? await all(env, `SELECT external_id FROM orders WHERE source = 'whop' AND external_id IN (${list.map((_, i) => `?${i + 1}`)})`, ...list.map((x) => x.id)) : [];
  const known = new Set(saved.map((x) => x.external_id));
  const found = await lookups(env);
  let added = 0;
  let foreign = 0;
  let more = false;
  for (const pay of list.filter((x) => !known.has(x.id))) {
    if (added >= ADD) { more = true; break; }
    const { result } = await saveWhopOrder(env, pay, { at, ...found, have: null });
    if (result === 'added') added += 1;
    if (result === 'not_usd') foreign += 1;
  }
  if (more) {
    await setSetting(env, 'whop_page', JSON.stringify({ after: page?.after || null, started }));
  } else if (r.data.page_info?.has_next_page) {
    await setSetting(env, 'whop_page', JSON.stringify({ after: r.data.page_info.end_cursor, started }));
  } else {
    await setSetting(env, 'whop_page', '');
    // A week back again: a sale that started slowly can be paid days after it was made.
    await setSetting(env, 'whop_since', String(started - 7 * DAY));
  }

  const again = await all(env, "SELECT * FROM orders WHERE source = 'whop' AND status IN ('new','sent','shipped','delivered') AND paid_at > ?1 AND updated_at < ?2 ORDER BY updated_at ASC LIMIT ?3",
    at - 120 * DAY, at, RECHECK);
  let failure = '';
  for (const have of again) {
    const one_ = await s.call(`/payments/${have.external_id}`);
    if (!one_.ok) {
      failure ||= one_.why;
      await run(env, 'UPDATE orders SET updated_at = ?2 WHERE id = ?1', have.id, at);
      continue;
    }
    const { result } = await saveWhopOrder(env, one_.data, { at, ...found, have });
    if (result === 'same') await run(env, 'UPDATE orders SET updated_at = ?2 WHERE id = ?1', have.id, at);
  }
  if (failure) return note(false, failure);
  return note(true, foreign ? 'Some sales were not in US dollars. Look for them in Whop.' : '');
}

export async function resetWhopSync(env) {
  for (const k of ['whop_since', 'whop_page', 'whop_sync']) await setSetting(env, k, '');
}

// ---------- instant alerts ----------

const EVENTS = ['payment.succeeded', 'refund.created', 'refund.updated', 'dispute.created', 'dispute.updated'];

// Standard Webhooks: the whole "ws_..." secret is the key, and an alert older than 5 minutes is refused.
export async function verifyWhop(bytes, headers, secret, at = now()) {
  const id = headers.get('webhook-id');
  const time = headers.get('webhook-timestamp');
  const signed = headers.get('webhook-signature');
  if (!secret || !id || !time || !signed || !(Math.abs(at / 1000 - Number(time)) <= 300)) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, await new Blob([`${id}.${time}.`, bytes]).arrayBuffer()));
  const want = `v1,${btoa(String.fromCharCode(...sig))}`;
  return signed.split(' ').some((x) => safeEqual(x, want));
}

// Returns the status to answer with. Whop sends it again after any error.
export async function whopWebhook(env, req) {
  let c;
  let secret;
  try { c = await connection(env); secret = await readSecret(env, 'whop_webhook'); } catch { return 503; }
  if (!c || !secret) return 503;
  const bytes = await req.arrayBuffer();
  if (!(await verifyWhop(bytes, req.headers, secret))) return 401;
  let body = null;
  try { body = JSON.parse(new TextDecoder().decode(bytes)); } catch { /* refused below */ }
  const id = String(body?.type || '').startsWith('payment.') ? body?.data?.id : body?.data?.payment?.id;
  if (!/^pay_\w+$/.test(id || '')) return 400;
  // We keep only the sale number from the alert and ask Whop for the sale itself.
  const r = await call(c.key, `/payments/${id}`);
  if (r.status === 404) return 200;
  if (!r.ok) return 503;
  await saveWhopOrder(env, r.data, await lookups(env));
  return 200;
}

export async function unlistenWhop(env) {
  const s = await open(env);
  const old = await getSetting(env, 'whop_hook');
  if (s.ok && old) await s.call(`/webhooks/${old}`, { method: 'DELETE' });
  await setSetting(env, 'whop_hook', '');
  await forgetSecret(env, 'whop_webhook');
}

// Called after she saves her key. A failure here is fine: the 15 minute check still runs.
export async function listenWhop(env, origin) {
  await resetWhopSync(env);
  await unlistenWhop(env);
  const s = await open(env);
  if (!s.ok) return false;
  const r = await s.call('/webhooks', { method: 'POST', body: { url: `${origin}/whop/webhook`, events: EVENTS, api_version_date: VERSION, title: 'My shop' } });
  if (!r.ok || !r.data.webhook_secret) return false;
  await saveSecret(env, 'whop_webhook', r.data.webhook_secret);
  await setSetting(env, 'whop_hook', String(r.data.id || ''));
  return true;
}

// ---------- shipped ----------

export async function sendWhopTracking(env, order, tracking) {
  const s = await open(env);
  if (!s.ok) return no(s.why);
  const number = String(tracking || '').trim();
  if (!number) return no('Whop needs a tracking number. Add it, or mark it shipped inside Whop.');
  if (/^https?:/i.test(number)) return no('Whop takes a tracking number, not a link. Mark it shipped inside Whop.');
  const items = JSON.parse(order.items).filter((l) => l.line);
  if (!items.length) return no('Mark this one shipped inside Whop.');
  const body = { label: { tracking_number: number }, line_items: items.map((l) => ({ line_item_id: l.line, quantity: l.qty })) };
  const r = await s.call('/shipments', { method: 'POST', body, once: await onceKey('ship', order.external_id, body) });
  return r.ok ? { ok: true, say: 'Whop has your tracking number.' } : no(r.why);
}
