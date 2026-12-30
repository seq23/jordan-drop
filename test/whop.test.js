// Her Whop account: paid sales come in once, a failed read is never "done", a half made
// box or club is never called done, and money and messages for those orders stay in Whop.
// Whop is faked with replies in the shape of its API v1 (version date 2026-12-23); nothing
// here talks to a real account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import worker from '../src/index.js';
import { makeShop, withFetch } from './harness.js';
import { step, saveStep, testStep, forgetStep } from '../src/lib/providers.js';
import { pullWhop, publishToWhop, createClub, readClub, clubMembers, verifyWhop, PART_REFUND, DISPUTED, NO_ADDRESS } from '../src/lib/whop.js';
import { CANCEL_WITH_SUPPLIER } from '../src/lib/shopify.js';
import { getSetting } from '../src/lib/core.js';
import { readSecret } from '../src/lib/security.js';

const SECRET = 'ws_' + '0123456789abcdef'.repeat(4);
const KEY = 'wk_' + 'a'.repeat(40);
const ctx = { origin: 'https://shop.test', settings: {} };
const ok = (body) => ({ body });
const down = { status: 500, body: {} };

// `routes` maps "METHOD /path" (a pattern) to an answer. Anything not listed is a dead Whop.
async function whop(routes, work) {
  let seen;
  return withFetch(async (method, url) => {
    const at = `${method} ${url.host === 'api.whop.com' ? url.pathname.replace('/api/v1', '') : url.host}`;
    const hit = Object.keys(routes).find((k) => new RegExp(`^${k}$`).test(at));
    if (!hit) return down;
    const sent = seen.at(-1).body;
    return routes[hit](url, typeof sent === 'string' ? JSON.parse(sent) : sent);
  }, (calls) => { seen = calls; return work(calls); });
}

const LINK = {
  'GET /accounts/me': () => ok({ id: 'biz_1' }),
  'POST /webhooks': () => ok({ id: 'hook_1', webhook_secret: SECRET }),
  'DELETE /webhooks/hook_1': () => ok({}),
};

async function connected() {
  const shop = makeShop({ STRIPE_SECRET_KEY: 'sk_test_abc' });
  await shop.signIn();
  const res = await whop(LINK, () => saveStep(shop.env, step('whop'), { whop_key: KEY }, ctx));
  assert.equal(res.ok, true, res.say);
  return shop;
}

const usd = (amount, currency = 'usd') => ({ amount, currency });
const DAY = 86400000;
const soon = () => new Date(Date.now() - DAY).toISOString();
const pay = (over = {}) => ({
  id: 'pay_101', status: 'paid', substatus: 'succeeded', created_at: soon(), paid_at: soon(), currency: 'usd',
  total: usd('47.00'), subtotal: usd('42.00'), refunded_amount: null, product_id: 'prod_box', variant_id: 'variant_box',
  customer_email: 'buyer@example.com', customer_phone: null, user: { id: 'user_1', username: 'testbuyer', name: 'Test Buyer' },
  shipping_address: { name: 'Test Buyer', line1: '1 Test St', line2: null, city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' },
  line_items: [{ id: 'li_1', product_id: 'prod_box', variant_id: 'variant_box', product_title: 'Night Box', quantity: 1, shipped_quantity: 0, subtotal: usd('42.00') }],
  ...over,
});
const page = (data, info = { has_next_page: false }) => () => ok({ data, page_info: info });
const saved = (shop) => shop.rows("SELECT * FROM orders WHERE source = 'whop' ORDER BY id");
const pull = (shop, list, at) => whop({ 'GET /payments': page(list), 'GET /payments/pay_\\w+': (url) => ok(list.find((p) => url.pathname.endsWith(p.id)) || {}) }, () => pullWhop(shop.env, at));

function box(shop, over = {}) {
  const p = { slug: 'night-box', name: 'Night Box', price_cents: 4200, cost_cents: 1500, status: 'live', is_sample: 0, in_stock: 1, image: '', whop_id: '', whop_variant_id: '', ...over };
  shop.env.DB.raw.prepare('INSERT INTO products (slug,name,price_cents,cost_cents,status,is_sample,in_stock,image,whop_id,whop_variant_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,1)')
    .run(p.slug, p.name, p.price_cents, p.cost_cents, p.status, p.is_sample, p.in_stock, p.image, p.whop_id, p.whop_variant_id);
  return shop.rows('SELECT * FROM products WHERE slug = ?', p.slug)[0];
}
const reread = (shop, p) => shop.rows('SELECT * FROM products WHERE id = ?', p.id)[0];
const sentBodies = (calls, method, end) => calls.filter((c) => c.method === method && new URL(c.url).pathname.endsWith(end)).map((c) => JSON.parse(c.body));

// ---------- the key ----------

test('a key Whop will not take does not count as connected, and no alerts are set up', async () => {
  const shop = makeShop();
  await shop.signIn();
  for (const status of [401, 403, 500]) {
    const res = await whop({ 'GET /accounts/me': () => ({ status, body: {} }) }, () => saveStep(shop.env, step('whop'), { whop_key: KEY }, ctx));
    assert.equal(res.ok, false, String(status));
  }
  assert.equal(await getSetting(shop.env, 'ok_whop'), '');
  assert.equal(await readSecret(shop.env, 'whop_webhook'), '');
});

test('saving the key sets up the instant alerts, and forgetting it turns them off', async () => {
  const shop = makeShop();
  await shop.signIn();
  let asked;
  await whop({ ...LINK, 'POST /webhooks': (_u, body) => { asked = body; return ok({ id: 'hook_1', webhook_secret: SECRET }); } },
    () => saveStep(shop.env, step('whop'), { whop_key: KEY }, ctx));
  assert.equal(asked.url, 'https://shop.test/whop/webhook');
  assert.deepEqual(asked.events, ['payment.succeeded', 'refund.created', 'refund.updated', 'dispute.created', 'dispute.updated']);
  assert.equal(await readSecret(shop.env, 'whop_webhook'), SECRET);
  await whop(LINK, async (calls) => {
    await forgetStep(shop.env, step('whop'));
    assert.equal(calls.filter((c) => c.method === 'DELETE' && c.url.endsWith('/webhooks/hook_1')).length, 1);
  });
  assert.equal(await readSecret(shop.env, 'whop_webhook'), '');
});

test('when Whop will not take the alert address, the key still works and she is told about the 15 minute check', async () => {
  const shop = makeShop();
  await shop.signIn();
  const res = await whop({ 'GET /accounts/me': () => ok({ id: 'biz_1' }) }, () => saveStep(shop.env, step('whop'), { whop_key: KEY }, ctx));
  assert.equal(res.ok, true, res.say);
  assert.match(res.say, /every 15 minutes/);
});

// ---------- a box on Whop ----------

const SELL = {
  'POST /products': () => ok({ id: 'prod_box' }),
  'GET /products/prod_box': () => ok({ id: 'prod_box' }),
  'PATCH /products/prod_box': () => ok({ id: 'prod_box' }),
  'POST /variants': () => ok({ id: 'variant_box', purchase_url: '/checkout/variant_box' }),
  'PATCH /variants/variant_box': () => ok({ id: 'variant_box', purchase_url: '/checkout/variant_box' }),
};

test('only a live box that is not an example goes to Whop', async () => {
  const shop = await connected();
  for (const over of [{ slug: 'a', status: 'draft' }, { slug: 'b', is_sample: 1 }, { slug: 'c', price_cents: 50 }]) {
    const res = await whop(SELL, async (calls) => {
      const r = await publishToWhop(shop.env, box(shop, over));
      assert.equal(calls.length, 0, over.slug);
      return r;
    });
    assert.equal(res.ok, false, over.slug);
  }
});

test('a box is made once; a second press changes it and does not make another', async () => {
  const shop = await connected();
  const p = box(shop);
  await whop(SELL, async (calls) => {
    const first = await publishToWhop(shop.env, p);
    assert.deepEqual(first, { ok: true, say: 'It is for sale on Whop.' });
    assert.equal(sentBodies(calls, 'POST', '/products')[0].collect_shipping_address, true);
    assert.equal(sentBodies(calls, 'POST', '/variants')[0].initial_price, 42);
    assert.ok(calls.find((c) => c.url.endsWith('/products')).headers['idempotency-key']);
    await publishToWhop(shop.env, reread(shop, p));
    assert.equal(sentBodies(calls, 'POST', '/products').length, 1);
    assert.equal(sentBodies(calls, 'POST', '/variants').length, 1);
  });
  assert.equal(reread(shop, p).whop_url, 'https://whop.com/checkout/variant_box');
});

test('a box whose price did not save is not called done, and the next press does not make a second box', async () => {
  const shop = await connected();
  const p = box(shop);
  const half = await whop({ ...SELL, 'POST /variants': () => down }, () => publishToWhop(shop.env, p));
  assert.equal(half.ok, false);
  assert.match(half.say, /price did not save/);
  assert.equal(reread(shop, p).whop_url, '');
  await whop(SELL, async (calls) => {
    assert.equal((await publishToWhop(shop.env, reread(shop, p))).ok, true);
    assert.equal(sentBodies(calls, 'POST', '/products').length, 0);
  });
});

test('a sold out box is sold out on Whop too', async () => {
  const shop = await connected();
  await whop(SELL, async (calls) => {
    const res = await publishToWhop(shop.env, box(shop, { in_stock: 0 }));
    assert.match(res.say, /sold out/);
    const terms = sentBodies(calls, 'POST', '/variants')[0];
    assert.equal(terms.unlimited_stock, false);
    assert.equal(terms.stock, 0);
  });
});

test('her photo goes over, and a photo that fails is said, not hidden', async () => {
  const shop = await connected();
  await shop.env.MEDIA.put('p/night.webp', new Uint8Array([1, 2, 3]), { httpMetadata: {} });
  const files = {
    'POST /files': () => ok({ id: 'file_1', upload_url: 'https://upload.example/put', upload_headers: {} }),
    'PUT upload.example': () => ok({}),
    'GET /files/file_1': () => ok({ upload_status: 'ready' }),
  };
  await whop({ ...SELL, ...files }, async (calls) => {
    const res = await publishToWhop(shop.env, box(shop, { image: '/img/p/night.webp' }));
    assert.deepEqual(res, { ok: true, say: 'It is for sale on Whop.' });
    assert.deepEqual(sentBodies(calls, 'POST', '/products')[0].gallery_images, [{ id: 'file_1' }]);
  });
  const bad = await whop(SELL, () => publishToWhop(shop.env, box(shop, { slug: 'two', image: '/img/p/night.webp' })));
  assert.equal(bad.ok, true);
  assert.match(bad.say, /photo did not go over/);
});

// ---------- the Drop Club ----------

test('the Drop Club takes a real price, is made once, and a half made one is not called done', async () => {
  const shop = await connected();
  const routes = {
    'POST /products': () => ok({ id: 'prod_club' }),
    'GET /products/prod_club': () => ok({ id: 'prod_club' }),
    'POST /variants': () => ok({ id: 'variant_club', purchase_url: 'https://whop.com/checkout/variant_club' }),
  };
  for (const typed of ['', '0', '0.50', '501', 'ten']) {
    assert.equal((await whop(routes, () => createClub(shop.env, typed, 'My Shop'))).ok, false, typed);
  }
  const half = await whop({ ...routes, 'POST /variants': () => down }, () => createClub(shop.env, '$9', 'My Shop'));
  assert.equal(half.ok, false);
  assert.equal((await readClub(shop.env)).url, undefined);
  await whop(routes, async (calls) => {
    assert.equal((await createClub(shop.env, '$9', 'My Shop')).ok, true);
    assert.equal(sentBodies(calls, 'POST', '/products').length, 0);
    const terms = sentBodies(calls, 'POST', '/variants')[0];
    assert.deepEqual([terms.billing_type, terms.billing_period, terms.renewal_price], ['renewal', 30, 9]);
  });
  assert.equal((await readClub(shop.env)).price_cents, 900);
  const again = await whop(routes, () => createClub(shop.env, '$12', 'My Shop'));
  assert.equal(again.ok, false);
  assert.match(again.say, /already have/);
});

test('when Whop does not say how many are paying, the page does not say zero', async () => {
  const shop = await connected();
  const club = { product_id: 'prod_club', url: 'https://whop.com/checkout/x', price_cents: 900 };
  assert.equal(await whop({}, () => clubMembers(shop.env, club)), null);
  assert.equal(await whop({ 'GET /memberships': () => ok({ data: [] }) }, () => clubMembers(shop.env, club)), null);
  assert.equal(await whop({ 'GET /memberships': () => ok({ data: [], page_info: { total_count: 0 } }) }, () => clubMembers(shop.env, club)), 0);
});

// ---------- sales ----------

test('a paid Whop sale lands on Orders once, however often it is read', async () => {
  const shop = await connected();
  box(shop, { whop_id: 'prod_box', whop_variant_id: 'variant_box' });
  assert.equal((await pull(shop, [pay()])).ok, true);
  await pull(shop, [pay()]);
  const [o, ...more] = saved(shop);
  assert.equal(more.length, 0);
  assert.deepEqual([o.status, o.total_cents, o.subtotal_cents, o.test, o.email, o.name, o.issue], ['new', 4700, 4200, 0, 'buyer@example.com', 'Test Buyer', '']);
  assert.match(o.address, /1 Test St[\s\S]*Austin, TX 78701/);
  const [item] = JSON.parse(o.items);
  assert.deepEqual([item.name, item.price_cents, item.cost_cents, item.line], ['Night Box', 4200, 1500, 'li_1']);
});

test('a sale that is not paid, already given back, or not in US dollars is not an order to ship', async () => {
  const shop = await connected();
  const res = await pull(shop, [
    pay({ id: 'pay_1', status: 'open' }),
    pay({ id: 'pay_2', substatus: 'refunded' }),
    pay({ id: 'pay_3', total: usd('40.00', 'eur'), currency: 'eur' }),
  ]);
  assert.equal(saved(shop).length, 0);
  assert.match(res.say, /not in US dollars/);
});

test('a refund, a dispute and a missing address are each said on the order', async () => {
  const shop = await connected();
  await pull(shop, [
    pay({ id: 'pay_1', substatus: 'partially_refunded', refunded_amount: usd('7.00') }),
    pay({ id: 'pay_2', substatus: 'dispute_needs_response' }),
    pay({ id: 'pay_3', shipping_address: null }),
  ]);
  const by = Object.fromEntries(saved(shop).map((o) => [o.external_id, o]));
  assert.deepEqual([by.pay_1.issue, by.pay_1.total_cents], [PART_REFUND, 4000]);
  assert.equal(by.pay_2.issue, DISPUTED);
  assert.equal(by.pay_3.issue, NO_ADDRESS);
});

test('money given back in Whop later takes the order off the to do list, and warns if it already went to the supplier', async () => {
  const shop = await connected();
  await pull(shop, [pay({ id: 'pay_1' }), pay({ id: 'pay_2' })]);
  const [, b] = saved(shop);
  await shop.post(`/admin/orders/${b.id}/sent`);
  await pull(shop, [pay({ id: 'pay_1', substatus: 'refunded' }), pay({ id: 'pay_2', substatus: 'refunded' })], Date.now() + 1000);
  const [x, y] = saved(shop);
  assert.deepEqual([x.status, x.total_cents, y.status, y.issue], ['refunded', 4700, 'refunded', CANCEL_WITH_SUPPLIER]);
});

test('a club payment has nothing to ship', async () => {
  const shop = await connected();
  await whop({ 'POST /products': () => ok({ id: 'prod_club' }), 'POST /variants': () => ok({ id: 'variant_club', purchase_url: '/c' }) },
    () => createClub(shop.env, '9', 'My Shop'));
  await pull(shop, [pay({ product_id: 'prod_club', variant_id: 'variant_club', total: usd('9.00'), subtotal: usd('9.00'), shipping_address: null, line_items: [] })]);
  const [o] = saved(shop);
  assert.deepEqual([o.status, o.issue, o.total_cents], ['delivered', '', 900]);
  const seen = await shop.req(`/admin/orders/${o.id}`);
  assert.match(seen.text, /Club payment\. Nothing to ship/);
});

test('a read Whop does not answer is not done: the next run asks from the same place', async () => {
  const shop = await connected();
  for (const reply of [() => down, () => ok({ nope: true }), () => ({ status: 401, body: {} })]) {
    const res = await whop({ 'GET /payments': reply }, () => pullWhop(shop.env));
    assert.equal(res.ok, false, res.say);
  }
  assert.equal(await getSetting(shop.env, 'whop_since'), '');
  await pull(shop, []);
  assert.notEqual(await getSetting(shop.env, 'whop_since'), '');
});

test('a second look that fails is not reported as a good check', async () => {
  const shop = await connected();
  await pull(shop, [pay()]);
  const res = await whop({ 'GET /payments': page([]) }, () => pullWhop(shop.env, Date.now() + 1000));
  assert.equal(res.ok, false);
});

test('one unreadable saved Whop sale moves back and the next refund is applied', async () => {
  const shop = await connected();
  const first = Date.now();
  await pull(shop, [pay({ id: 'pay_1' })], first);
  await pull(shop, [pay({ id: 'pay_1' }), pay({ id: 'pay_2' })], first + 1);
  const at = first + 1000;
  const res = await whop({
    'GET /payments': page([]),
    'GET /payments/pay_1': () => ({ status: 404, body: {} }),
    'GET /payments/pay_2': () => ok(pay({ id: 'pay_2', substatus: 'refunded' })),
  }, () => pullWhop(shop.env, at));
  assert.equal(res.ok, false);
  assert.match(res.say, /Whop said no/);
  const [unreadable, refunded] = saved(shop);
  assert.equal(refunded.status, 'refunded');
  assert.equal(unreadable.status, 'new');
  assert.equal(unreadable.updated_at, at);
});

test('a busy day is read a few at a time, and nothing is passed over', async () => {
  const shop = await connected();
  const many = Array.from({ length: 9 }, (_, i) => pay({ id: `pay_${i + 1}` }));
  await pull(shop, many, Date.now());
  assert.equal(saved(shop).length, 6);
  assert.equal(await getSetting(shop.env, 'whop_since'), '');
  await pull(shop, many, Date.now() + 1000);
  assert.equal(saved(shop).length, 9);
  assert.notEqual(await getSetting(shop.env, 'whop_since'), '');
});

test('a long list is read page by page before the place moves on', async () => {
  const shop = await connected();
  await whop({ 'GET /payments': page([pay({ id: 'pay_1' })], { has_next_page: true, end_cursor: 'next1' }) }, () => pullWhop(shop.env));
  assert.equal(await getSetting(shop.env, 'whop_since'), '');
  await whop({ 'GET /payments': page([]), 'GET /payments/pay_1': () => ok(pay({ id: 'pay_1' })) }, async (calls) => {
    await pullWhop(shop.env, Date.now() + 1000);
    assert.equal(new URL(calls[0].url).searchParams.get('after'), 'next1');
  });
  assert.notEqual(await getSetting(shop.env, 'whop_since'), '');
});

// ---------- instant alerts ----------

function alert(shop, body, { secret = SECRET, ago = 0 } = {}) {
  const raw = JSON.stringify(body);
  const time = String(Math.floor(Date.now() / 1000) - ago);
  const sig = createHmac('sha256', secret).update(`msg_1.${time}.${raw}`).digest('base64');
  return shop.req('/whop/webhook', { method: 'POST', body: raw, anon: true, headers: { 'webhook-id': 'msg_1', 'webhook-timestamp': time, 'webhook-signature': `v1,${sig}` } });
}
const PAID = { type: 'payment.succeeded', data: { id: 'pay_101', total: usd('1.00') } };

test('an alert is checked the way Standard Webhooks signs it', async () => {
  const bytes = new TextEncoder().encode('{"id":"msg_bQPHmO2eBnHYtWWuxAN9K3Xd","type":"payment.succeeded","api_version":"v1"}');
  const headers = new Headers({ 'webhook-id': 'msg_bQPHmO2eBnHYtWWuxAN9K3Xd', 'webhook-timestamp': '1786381404', 'webhook-signature': 'v1,046B11XXOpx7zrQSTM+XYW8FwYZ+NqHCuvMDAF5Wr/A=' });
  assert.equal(await verifyWhop(bytes, headers, SECRET, 1786381404000), true);
  assert.equal(await verifyWhop(bytes, headers, SECRET, 1786381404000 + 301000), false);
  assert.equal(await verifyWhop(bytes, headers, 'ws_' + 'f'.repeat(64), 1786381404000), false);
});

test('an alert with the wrong secret, or an old one, is refused and nothing is saved', async () => {
  const shop = await connected();
  await whop({ 'GET /payments/pay_101': () => ok(pay()) }, async (calls) => {
    assert.equal((await alert(shop, PAID, { secret: 'ws_' + 'f'.repeat(64) })).status, 401);
    assert.equal((await alert(shop, PAID, { ago: 600 })).status, 401);
    assert.equal(calls.length, 0);
  });
  assert.equal(saved(shop).length, 0);
});

test('a signed alert takes the sale from Whop, not from the alert', async () => {
  const shop = await connected();
  const res = await whop({ 'GET /payments/pay_101': () => ok(pay()) }, () => alert(shop, PAID));
  assert.equal(res.status, 200);
  assert.equal(saved(shop)[0].total_cents, 4700);
});

test('an alert we cannot check with Whop asks to be sent again', async () => {
  const shop = await connected();
  assert.equal((await whop({}, () => alert(shop, PAID))).status, 503);
  assert.equal((await whop({}, () => alert(makeShop(), PAID))).status, 503);
  assert.equal(saved(shop).length, 0);
});

// ---------- money, messages and shipping ----------

test('money and notes for a Whop order stay in Whop, even if the form is forged', async () => {
  const shop = await connected();
  await pull(shop, [pay()]);
  const [o] = saved(shop);
  await withFetch(async () => ({ body: {} }), async (calls) => {
    for (const [action, fields] of [['refund', {}], ['delay', { date: '2027-01-30' }], ['reply', { reply: 'cancel' }]]) {
      const res = await shop.post(`/admin/orders/${o.id}/${action}`, fields);
      assert.match(res.text, /Do this in Whop/, action);
    }
    assert.equal(calls.length, 0);
  });
  const [row] = saved(shop);
  assert.deepEqual([row.status, row.delay_notice_at], ['new', null]);
});

test('marking it shipped tells Whop the tracking number, and says when that failed', async () => {
  const shop = await connected();
  await pull(shop, [pay({ id: 'pay_1' }), pay({ id: 'pay_2' })]);
  const [a, b] = saved(shop);
  await whop({ 'POST /shipments': () => ok({ id: 'ship_1' }) }, async (calls) => {
    const good = await shop.post(`/admin/orders/${a.id}/shipped`, { tracking: '1Z999' });
    assert.match(good.text, /Whop has your tracking number/);
    const body = sentBodies(calls, 'POST', '/shipments')[0];
    assert.deepEqual(body, { label: { tracking_number: '1Z999' }, line_items: [{ line_item_id: 'li_1', quantity: 1 }] });
    assert.ok(!calls.some((c) => c.url.includes('resend')));
  });
  const bad = await whop({}, () => shop.post(`/admin/orders/${b.id}/shipped`, { tracking: '1Z998' }));
  assert.match(bad.text, /We could not reach Whop/);
  assert.doesNotMatch(bad.text, /Whop has your tracking number/);
});

// ---------- her pages and the timer ----------

test('Orders and Sales today show Whop only once she has connected it', async () => {
  const plain = makeShop();
  await plain.signIn();
  assert.doesNotMatch((await plain.req('/admin/orders')).text, /Get Whop orders now/);
  const shop = await connected();
  assert.match((await shop.req('/admin/orders')).text, /Get Whop orders now/);
  const res = await whop({ 'GET /payments': () => down }, () => shop.post('/admin/orders/check-whop'));
  assert.match(res.text, /We could not reach Whop/);
});

const tick = async (shop, scheduledTime) => {
  const waits = [];
  await worker.scheduled({ scheduledTime }, shop.env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
};

test('the timer asks Whop for sales only once she has connected it', async () => {
  await withFetch(async () => ({ body: {} }), async (calls) => {
    await tick(makeShop(), 0);
    assert.equal(calls.length, 0);
  });
  const shop = await connected();
  await whop({ 'GET /payments': page([pay()]) }, () => tick(shop, 0));
  assert.equal(saved(shop).length, 1);
});

test('with both shops connected the timer takes turns, so one run stays inside the database limit', async () => {
  const shop = await connected();
  const { saveSecret } = await import('../src/lib/security.js');
  for (const [k, v] of [['shopify_shop', 'night-shop.myshopify.com'], ['shopify_client_id', 'a'.repeat(32)], ['shopify_secret', 'shpss_' + 'b'.repeat(30)]]) await saveSecret(shop.env, k, v);
  const asked = async (at) => withFetch(async () => ({ status: 500, body: {} }), async (calls) => {
    await tick(shop, at);
    return [...new Set(calls.map((c) => (new URL(c.url).host === 'api.whop.com' ? 'whop' : 'shopify')))];
  });
  assert.deepEqual(await asked(900000 * 2), ['shopify']);
  assert.deepEqual(await asked(900000 * 3), ['whop']);
});
