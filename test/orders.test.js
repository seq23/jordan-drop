// Late orders: what the buyer is promised, and that the promise is kept with nobody tapping anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { createPending, markPaid, getOrder, delayOrder, delayReply, autoRefund, mustCancel, cancelBy } from '../src/lib/orders.js';
import { makeShop, withFetch } from './harness.js';

const DAY = 86400000;
const PAID_AT = Date.UTC(2026, 0, 5, 12);

async function paid(shop, n = 1, at = PAID_AT) {
  const lines = [{ id: 1, qty: 1, name: 'Night Kit', slug: 'night-kit', price_cents: 4200, cost_cents: 1500, ship_days_min: 2, ship_days_max: 5 }];
  const made = await createPending(shop.env, { lines, subtotal: 4200, shipping: 0, total: 4200 }, { friend: false, test: true });
  shop.env.DB.raw.prepare('UPDATE orders SET stripe_session_id = ? WHERE id = ?').run(`cs_${n}`, made.id);
  await markPaid(shop.env, { id: `cs_${n}`, payment_status: 'paid', amount_total: 4200, currency: 'usd', payment_intent: `pi_${n}`, customer_details: { email: `buyer${n}@example.com` } }, at);
  return getOrder(shop.env, made.id);
}
const delay = async (shop, o, by, at) => delayOrder(shop.env, await getOrder(shop.env, o.id), by, at);
const get = (shop, o) => getOrder(shop.env, o.id);
const refunded = async () => ({ body: { id: 're_1', status: 'succeeded' } });
const shopWithKey = () => makeShop({ STRIPE_SECRET_KEY: 'sk_test_x' });

test('a short first delay keeps the order and never refunds it by itself', async () => {
  const shop = shopWithKey();
  const o = await paid(shop);
  const r = await delay(shop, o, o.promised_by + 10 * DAY, PAID_AT + DAY);
  assert.equal(r.needsConsent, false);
  await withFetch(refunded, async (calls) => {
    assert.deepEqual(await autoRefund(shop.env, o.promised_by + 60 * DAY), []);
    assert.equal(calls.length, 0);
  });
});

test('a delay over 30 days with no yes is refunded at the first promised date, not before', async () => {
  const shop = shopWithKey();
  const o = await paid(shop);
  const r = await delay(shop, o, o.promised_by + 40 * DAY, PAID_AT + DAY);
  assert.equal(r.needsConsent, true);
  await withFetch(refunded, async (calls) => {
    assert.deepEqual(await autoRefund(shop.env, o.promised_by - 1), []);
    assert.equal(calls.length, 0);
    const done = await autoRefund(shop.env, o.promised_by);
    assert.equal(done.length, 1);
    assert.equal(done[0].ok, true);
    assert.equal(calls[0].params.get('payment_intent'), 'pi_1');
  });
  assert.equal((await get(shop, o)).status, 'refunded');
  await withFetch(refunded, async (calls) => {
    assert.deepEqual(await autoRefund(shop.env, o.promised_by + DAY), []);
    assert.equal(calls.length, 0);
  });
});

test('she said yes: no refund', async () => {
  const shop = shopWithKey();
  const o = await paid(shop, 1, Date.now());
  await delay(shop, o, o.promised_by + 40 * DAY);
  assert.equal(await delayReply(shop.env, await get(shop, o), 'keep'), true);
  await withFetch(refunded, async (calls) => {
    assert.deepEqual(await autoRefund(shop.env, o.promised_by + DAY), []);
    assert.equal(calls.length, 0);
  });
});

test('a second delay gives until the date she already has, not one that has passed', async () => {
  const shop = shopWithKey();
  const o = await paid(shop);
  const first = o.promised_by + 10 * DAY;
  await delay(shop, o, first, PAID_AT + DAY);
  const at = o.promised_by + 2 * DAY;
  const r = await delay(shop, o, first + 10 * DAY, at);
  assert.equal(r.needsConsent, true);
  assert.equal(cancelBy(r.order), first);
  assert.equal(mustCancel(r.order, at), false);
  assert.equal(mustCancel(r.order, first), true);
});

test('a new note cannot buy more time than the one still waiting for her yes', async () => {
  const shop = shopWithKey();
  const o = await paid(shop);
  await delay(shop, o, o.promised_by + 40 * DAY, PAID_AT + DAY);
  const r = await delay(shop, o, o.promised_by + 80 * DAY, PAID_AT + 2 * DAY);
  assert.equal(cancelBy(r.order), o.promised_by);
});

test('once the order has to be refunded, a new date or a late yes cannot undo it', async () => {
  const shop = shopWithKey();
  const o = await paid(shop);
  await delay(shop, o, o.promised_by + 40 * DAY, PAID_AT + DAY);
  const late = await delay(shop, o, o.promised_by + 90 * DAY, o.promised_by);
  assert.equal(late.ok, false);
  assert.match(late.error, /refunded now/);
  assert.equal(await delayReply(shop.env, await get(shop, o), 'keep'), false);
  assert.equal((await get(shop, o)).delay_reply, '');
});

test('a buyer who canceled is refunded on the next run when the first try failed', async () => {
  const shop = shopWithKey();
  const o = await paid(shop, 1, Date.now());
  await delay(shop, o, o.promised_by + 10 * DAY);
  await withFetch(async () => ({ status: 500, body: {} }), async () => {
    const r = await shop.req(`/order/${o.id}`, { form: { t: o.token, reply: 'cancel' }, anon: true });
    assert.match(decodeURIComponent(r.location), /money back within 7 days/);
  });
  assert.equal((await get(shop, o)).status, 'new');
  assert.equal((await delay(shop, o, o.promised_by + 90 * DAY)).ok, false);
  assert.equal(await delayReply(shop.env, await get(shop, o), 'keep'), false);
  await withFetch(refunded, async () => assert.equal((await autoRefund(shop.env)).length, 1));
  assert.equal((await get(shop, o)).status, 'refunded');
});

test('an order that already shipped is never refunded by the timer', async () => {
  const shop = shopWithKey();
  const o = await paid(shop);
  await delay(shop, o, o.promised_by + 40 * DAY, PAID_AT + DAY);
  shop.env.DB.raw.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?").run(o.id);
  await withFetch(refunded, async (calls) => {
    assert.deepEqual(await autoRefund(shop.env, o.promised_by + DAY), []);
    assert.equal(calls.length, 0);
  });
});

test('the timer in the Worker refunds and writes the buyer one note; a failed refund writes none', async () => {
  const shop = shopWithKey();
  // Paid long ago, so the date to say yes by has passed today.
  const o = await paid(shop);
  await delay(shop, o, o.promised_by + 40 * DAY, PAID_AT + DAY);
  const run = async () => {
    const waits = [];
    await worker.scheduled({}, shop.env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  };
  const notes = () => shop.rows("SELECT * FROM outbox WHERE kind = 'refunded'");
  await withFetch(async () => ({ status: 500, body: {} }), run);
  assert.equal((await get(shop, o)).status, 'new');
  assert.equal(notes().length, 0);
  await withFetch(refunded, run);
  assert.equal((await get(shop, o)).status, 'refunded');
  assert.equal(notes().length, 1);
});

test('a refund Stripe does not confirm leaves the order as paid', async () => {
  const shop = shopWithKey();
  const o = await paid(shop);
  await delay(shop, o, o.promised_by + 40 * DAY, PAID_AT + DAY);
  await withFetch(async () => ({ body: { status: 'failed' } }), async () => assert.equal((await autoRefund(shop.env, o.promised_by))[0].ok, false));
  assert.equal((await get(shop, o)).status, 'new');
});

test('a new order has an empty delay answer, never a missing one', async () => {
  const shop = shopWithKey();
  const o = await paid(shop);
  assert.equal(o.delay_reply, '');
  assert.equal(o.delay_deadline, null);
  assert.throws(() => shop.env.DB.raw.prepare('UPDATE orders SET delay_reply = NULL WHERE id = ?').run(o.id), /NOT NULL/);
  assert.equal(mustCancel(o, o.promised_by + 90 * DAY), false);
  assert.equal(await delayReply(shop.env, o, 'cancel'), false);
});

test('the order page only changes with the secret link', async () => {
  const shop = shopWithKey();
  const o = await paid(shop, 1, Date.now());
  await delay(shop, o, o.promised_by + 10 * DAY);
  const r = await shop.req(`/order/${o.id}`, { form: { t: 'guess', reply: 'cancel' }, anon: true });
  assert.equal(r.status, 404);
  assert.equal((await get(shop, o)).delay_reply, '');
});
