// Money in: what Stripe is asked to charge, and which messages from Stripe the shop believes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { makeShop, withFetch } from './harness.js';

export function addProduct(shop, over = {}) {
  const p = { slug: 'night-kit', name: 'Night Kit', price_cents: 4200, cost_cents: 1500, status: 'live', ...over };
  shop.env.DB.raw.prepare('INSERT INTO products (slug,name,price_cents,cost_cents,status,created_at) VALUES (?,?,?,?,?,1)')
    .run(p.slug, p.name, p.price_cents, p.cost_cents, p.status);
  return shop.rows('SELECT id FROM products WHERE slug = ?', p.slug)[0].id;
}

const stripeOk = async (method, url) => {
  if (method === 'POST' && url.pathname === '/v1/checkout/sessions') return { body: { id: 'cs_test_1', url: 'https://checkout.stripe.test/pay' } };
  return { status: 404, body: { error: { message: 'not mocked' } } };
};

async function startOrder(shop, body = {}, extra = '') {
  const id = addProduct(shop);
  const res = await withFetch(stripeOk, async (calls) => {
    const r = await shop.req('/checkout', { form: body, headers: { cookie: `bag=${id}:2${extra}` } });
    return { r, calls };
  });
  return { ...res, id };
}

function sign(body, secret = 'whsec_test', at = Math.floor(Date.now() / 1000)) {
  return `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')}`;
}

const event = (over = {}) => JSON.stringify({
  type: 'checkout.session.completed',
  data: {
    object: {
      id: 'cs_test_1', payment_status: 'paid', amount_total: 8400 + Number(over.shipping ?? 0), currency: 'usd',
      payment_intent: 'pi_test_1', customer_details: { email: 'buyer@example.com', name: 'Test Buyer' }, ...over,
    },
  },
});

async function paidShop(extra = {}) {
  const shop = makeShop({ STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_test', ...extra });
  const { r } = await startOrder(shop);
  assert.equal(r.status, 303);
  return shop;
}

const hook = (shop, body, header) => shop.req('/stripe/webhook', { method: 'POST', body, headers: header ? { 'stripe-signature': header } : {}, anon: true });
const order = (shop) => shop.rows('SELECT * FROM orders WHERE id = 1')[0];
const total = (shop) => order(shop).total_cents;

test('checkout charges the price in the shop, never a price the buyer sends', async () => {
  const shop = makeShop({ STRIPE_SECRET_KEY: 'sk_test_x' });
  const { r, calls } = await startOrder(shop, { price_cents: '1', total_cents: '1', price: '0.01' }, ':1');
  assert.equal(r.location, 'https://checkout.stripe.test/pay');
  assert.equal(calls[0].params.get('line_items[0][price_data][unit_amount]'), '4200');
  assert.equal(calls[0].params.get('line_items[0][quantity]'), '2');
  assert.equal(order(shop).subtotal_cents, 8400);
  assert.equal(order(shop).status, 'pending');
});

test('checkout that Stripe refuses cancels the order and says no charge was made', async () => {
  const shop = makeShop({ STRIPE_SECRET_KEY: 'sk_test_x' });
  const id = addProduct(shop);
  const r = await withFetch(async () => ({ status: 500, body: {} }), () => shop.req('/checkout', { form: {}, headers: { cookie: `bag=${id}:1` } }));
  assert.equal(r.status, 409);
  assert.match(r.text, /You were not charged/);
  assert.equal(order(shop).status, 'canceled');
});

test('checkout with no Stripe key asks Stripe nothing and makes no order', async () => {
  const shop = makeShop();
  const id = addProduct(shop);
  await withFetch(stripeOk, async (calls) => {
    const r = await shop.req('/checkout', { form: {}, headers: { cookie: `bag=${id}:1` } });
    assert.match(r.text, /not turned on yet/);
    assert.equal(calls.length, 0);
  });
  assert.equal(shop.rows('SELECT * FROM orders').length, 0);
});

test('webhook with no signing secret is refused and marks nothing paid', async () => {
  const shop = makeShop({ STRIPE_SECRET_KEY: 'sk_test_x' });
  await startOrder(shop);
  const body = event({ amount_total: total(shop) });
  const r = await hook(shop, body, sign(body));
  assert.equal(r.status, 503);
  assert.equal(order(shop).status, 'pending');
});

test('webhook refuses a forged, missing, old or edited message', async () => {
  const shop = await paidShop();
  const body = event({ amount_total: total(shop) });
  const old = Math.floor(Date.now() / 1000) - 3600;
  const cases = [
    [body, null],
    [body, sign(body, 'whsec_wrong')],
    [body, sign(body, 'whsec_test', old)],
    [body.replace('buyer@example.com', 'thief@example.com'), sign(body)],
  ];
  for (const [sent, header] of cases) {
    const r = await hook(shop, sent, header);
    assert.equal(r.status, 400);
    assert.equal(order(shop).status, 'pending');
  }
});

test('a paid webhook marks the order once and writes one confirmation, even when Stripe repeats it', async () => {
  const shop = await paidShop();
  const body = event({ amount_total: total(shop) });
  assert.equal((await hook(shop, body, sign(body))).status, 200);
  const first = order(shop);
  assert.equal(first.status, 'new');
  assert.equal(first.payment_intent, 'pi_test_1');
  assert.ok(first.promised_by > first.paid_at);
  assert.equal(first.issue, '');
  assert.equal((await hook(shop, body, sign(body))).status, 200);
  assert.equal(order(shop).paid_at, first.paid_at);
  assert.equal(shop.rows("SELECT * FROM outbox WHERE kind = 'order-confirmed'").length, 1);
});

test('a test order says TEST in its confirmation email; a real order does not', async () => {
  for (const [key, expected] of [['sk_test_x', true], ['sk_live_x', false]]) {
    const shop = await paidShop({ STRIPE_SECRET_KEY: key });
    const body = event({ amount_total: total(shop) });
    await hook(shop, body, sign(body));
    const mail = shop.rows("SELECT * FROM outbox WHERE kind = 'order-confirmed'")[0];
    assert.equal(mail.subject.startsWith('TEST: '), expected, mail.subject);
    assert.equal(mail.body.startsWith('TEST ORDER. No real money was charged.'), expected);
  }
});

test('a finished checkout that is not paid stays unpaid', async () => {
  const shop = await paidShop();
  const body = event({ amount_total: total(shop), payment_status: 'unpaid' });
  await hook(shop, body, sign(body));
  assert.equal(order(shop).status, 'pending');
  assert.equal(order(shop).paid_at, null);
});

test('a different amount or money type is flagged before she ships', async () => {
  for (const over of [{ amount_total: 100 }, { currency: 'eur' }]) {
    const shop = await paidShop();
    const body = event({ amount_total: total(shop), ...over });
    await hook(shop, body, sign(body));
    assert.match(order(shop).issue, /different amount/);
  }
});

test('the thank-you page believes Stripe, not the link', async () => {
  const shop = await paidShop();
  await withFetch(async () => ({ body: { id: 'cs_test_1', payment_status: 'unpaid' } }), () => shop.req('/thanks?session_id=cs_test_1', { anon: true }));
  assert.equal(order(shop).paid_at, null);
  await withFetch(async () => ({ status: 500, body: {} }), () => shop.req('/thanks?session_id=cs_test_1', { anon: true }));
  assert.equal(order(shop).paid_at, null);
});

test('a signed webhook with a broken or empty body is refused, not a crash', async () => {
  const shop = await paidShop();
  for (const body of ['{not json', 'null', '{"type":"checkout.session.completed"}']) {
    const r = await hook(shop, body, sign(body));
    assert.equal(r.status, 400, body);
  }
  assert.equal(order(shop).status, 'pending');
});

const healthStripe = async (method, url) => {
  if (method === 'GET' && url.pathname === '/v1/balance') return { body: { object: 'balance' } };
  return stripeOk(method, url);
};

test('a stranger asking about checkout opens nothing in Stripe', async () => {
  const shop = makeShop({ STRIPE_SECRET_KEY: 'sk_test_x', HEALTH_KEY: 'health-secret' });
  addProduct(shop);
  for (const headers of [{}, { 'x-health-key': 'wrong' }]) {
    await withFetch(healthStripe, async (calls) => {
      const r = await shop.req('/api/health/checkout', { headers, anon: true });
      assert.equal(r.status, 200);
      assert.deepEqual(calls.filter((c) => c.method !== 'GET'), []);
      assert.equal(JSON.parse(r.text).products, undefined);
    });
  }
});

test('with no HEALTH_KEY set, an empty header opens nothing either', async () => {
  const shop = makeShop({ STRIPE_SECRET_KEY: 'sk_test_x' });
  addProduct(shop);
  await withFetch(healthStripe, async (calls) => {
    await shop.req('/api/health/checkout', { headers: { 'x-health-key': '' }, anon: true });
    assert.deepEqual(calls.filter((c) => c.method !== 'GET'), []);
  });
});

test('the deploy check with the key opens a real checkout for each product on sale', async () => {
  const shop = makeShop({ STRIPE_SECRET_KEY: 'sk_test_x', HEALTH_KEY: 'health-secret' });
  addProduct(shop);
  await withFetch(healthStripe, async (calls) => {
    const r = await shop.req('/api/health/checkout', { headers: { 'x-health-key': 'health-secret' }, anon: true });
    assert.equal(r.status, 200);
    assert.equal(calls.filter((c) => c.method === 'POST').length, 1);
    assert.equal(JSON.parse(r.text).products.length, 1);
  });
});

test('checkout health says not ok when Stripe refuses the key or nothing is set up', async () => {
  const refused = makeShop({ STRIPE_SECRET_KEY: 'sk_test_x' });
  addProduct(refused);
  await withFetch(async () => ({ status: 401, body: { error: { message: 'bad key' } } }), async () => {
    assert.equal((await refused.req('/api/health/checkout', { anon: true })).status, 503);
  });
  const none = makeShop();
  addProduct(none);
  assert.equal((await none.req('/api/health/checkout', { anon: true })).status, 503);
});
