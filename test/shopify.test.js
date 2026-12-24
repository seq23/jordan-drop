// Her Shopify shop: orders come in once, a failed read is never "done", and money and
// messages for those orders stay in Shopify. Shopify is faked with replies in the shape
// of the Admin GraphQL API 2026-10; nothing here talks to a real store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import worker from '../src/index.js';
import { makeShop, withFetch } from './harness.js';
import { step, saveStep, testStep } from '../src/lib/providers.js';
import { pullOrders, publishProduct, CANCEL_WITH_SUPPLIER } from '../src/lib/shopify.js';
import { getSetting, setSetting } from '../src/lib/core.js';

const SECRET = 'shpss_' + 'b'.repeat(30);
const KEYS = { shopify_shop: 'night-shop.myshopify.com', shopify_client_id: 'a'.repeat(32), shopify_secret: SECRET };
const SCOPES = ['write_products', 'write_publications', 'read_orders', 'write_merchant_managed_fulfillment_orders'];
const ctx = { origin: 'https://shop.test', settings: {} };
const ok = (data) => ({ body: { data } });
const scopes = (list) => () => ok({ currentAppInstallation: { accessScopes: list.map((handle) => ({ handle })) } });

// `replies` is matched in order: the first name found in the query answers it.
async function shopify(replies, work) {
  let seen;
  return withFetch(async (_method, url) => {
    if (url.pathname.endsWith('/access_token')) return { body: { access_token: 'day' } };
    const { query, variables } = JSON.parse(seen.at(-1).body);
    const hit = Object.keys(replies).find((k) => query.includes(k));
    return hit ? replies[hit](variables) : { status: 500, body: {} };
  }, (calls) => { seen = calls; return work(calls); });
}

async function connected() {
  const shop = makeShop({ STRIPE_SECRET_KEY: 'sk_test_abc' });
  await shop.signIn();
  const res = await shopify({ currentAppInstallation: scopes(SCOPES), webhookSubscriptionCreate: () => ok({ webhookSubscriptionCreate: { userErrors: [] } }) },
    () => saveStep(shop.env, step('shopify'), KEYS, ctx));
  assert.equal(res.ok, true, res.say);
  return shop;
}

const money = (amount) => ({ shopMoney: { amount, currencyCode: 'USD' } });
const order = (over = {}) => ({
  id: 'gid://shopify/Order/101', createdAt: '2026-12-20T15:00:00Z', processedAt: '2026-12-20T15:00:00Z', test: false, email: 'buyer@example.com',
  cancelledAt: null, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED',
  currentTotalPriceSet: money('47.00'), currentSubtotalPriceSet: money('42.00'), totalShippingPriceSet: money('5.00'),
  shippingAddress: { name: 'Test Buyer', address1: '1 Test St', city: 'Austin', provinceCode: 'TX', zip: '78701', countryCodeV2: 'US' },
  lineItems: { nodes: [{ title: 'Night Box', currentQuantity: 1, variant: { id: 'gid://shopify/ProductVariant/7' }, originalUnitPriceSet: money('42.00') }] },
  ...over,
});
const list = (nodes, pageInfo = { hasNextPage: false }) => () => ok({ orders: { nodes, pageInfo } });
const saved = (shop) => shop.rows("SELECT * FROM orders WHERE source = 'shopify'");
const pull = (shop, o) => shopify({ 'orders(first': list([o]) }, () => pullOrders(shop.env));

function box(shop, over = {}) {
  const p = { slug: 'night-box', name: 'Night Box', price_cents: 4200, cost_cents: 1500, status: 'live', is_sample: 0, shopify_variant_id: '', ...over };
  shop.env.DB.raw.prepare('INSERT INTO products (slug,name,price_cents,cost_cents,status,is_sample,shopify_variant_id,created_at) VALUES (?,?,?,?,?,?,?,1)')
    .run(p.slug, p.name, p.price_cents, p.cost_cents, p.status, p.is_sample, p.shopify_variant_id);
  return shop.rows('SELECT * FROM products WHERE slug = ?', p.slug)[0];
}

test('a key that is missing one permission does not count as connected', async () => {
  const shop = makeShop();
  await shop.signIn();
  const res = await shopify({ currentAppInstallation: scopes(SCOPES.filter((s) => s !== 'read_orders')) }, () => saveStep(shop.env, step('shopify'), KEYS, ctx));
  assert.equal(res.ok, false);
  assert.match(res.say, /missing: read_orders/);
  const again = await shopify({}, () => testStep(shop.env, step('shopify'), ctx));
  assert.equal(again.ok, false);
});

test('a paid Shopify order lands on Orders once, however often it is read', async () => {
  const shop = await connected();
  box(shop, { shopify_variant_id: 'gid://shopify/ProductVariant/7' });
  await pull(shop, order());
  await pull(shop, order());
  const rows = saved(shop);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].total_cents, 4700);
  assert.equal(JSON.parse(rows[0].items)[0].cost_cents, 1500);
  assert.match(rows[0].address, /1 Test St/);
  const page = await shop.req('/admin/orders');
  assert.match(page.text, /From Shopify/);
  assert.match(page.text, /Shopify checked/);
});

test('an order that is not paid, or not in US dollars, is not an order to ship', async () => {
  const shop = await connected();
  await pull(shop, order({ displayFinancialStatus: 'PENDING' }));
  const foreign = await pull(shop, order({ currentTotalPriceSet: { shopMoney: { amount: '47.00', currencyCode: 'CAD' } } }));
  assert.equal(saved(shop).length, 0);
  assert.match(foreign.say, /not in US dollars/);
});

for (const [word, change] of [['canceled', { cancelledAt: '2026-12-21T00:00:00Z' }], ['refunded', { displayFinancialStatus: 'REFUNDED' }]]) {
  test(`an order ${word} after she sent it to the supplier says so on the order page`, async () => {
    const shop = await connected();
    await pull(shop, order());
    const { id } = saved(shop)[0];
    await shop.post(`/admin/orders/${id}/sent`, { ref: 'S1' });
    await pull(shop, order(change));
    assert.equal(saved(shop)[0].status, word);
    assert.equal(saved(shop)[0].issue, CANCEL_WITH_SUPPLIER);
    assert.ok((await shop.req(`/admin/orders/${id}`)).text.includes(CANCEL_WITH_SUPPLIER));
    assert.match((await shop.req('/admin/orders')).text, /It needs a look/);
  });
}

test('a read Shopify does not answer is not done: the next run asks from the same place', async () => {
  const shop = await connected();
  await setSetting(shop.env, 'shopify_since', '1000000000000');
  for (const answer of [() => ({ status: 500, body: {} }), () => ok({}), () => ({ body: { errors: [{ message: 'no' }] } })]) {
    const r = await shopify({ 'orders(first': answer }, () => pullOrders(shop.env));
    assert.equal(r.ok, false);
    assert.equal(await getSetting(shop.env, 'shopify_since'), '1000000000000');
  }
  assert.equal(JSON.parse(await getSetting(shop.env, 'shopify_sync')).ok, false);
});

test('a long list is read page by page before the place moves on', async () => {
  const shop = await connected();
  await setSetting(shop.env, 'shopify_since', '1000000000000');
  await shopify({ 'orders(first': list([order()], { hasNextPage: true, endCursor: 'c1' }) }, () => pullOrders(shop.env));
  assert.equal(await getSetting(shop.env, 'shopify_since'), '1000000000000');
  let after;
  await shopify({ 'orders(first': (v) => { after = v.after; return list([])(); } }, () => pullOrders(shop.env));
  assert.equal(after, 'c1');
  assert.notEqual(await getSetting(shop.env, 'shopify_since'), '1000000000000');
});

async function alert(shop, body, secret = SECRET) {
  const text = JSON.stringify(body);
  return shop.req('/shopify/webhook', { method: 'POST', body: text, anon: true,
    headers: { 'x-shopify-hmac-sha256': createHmac('sha256', secret).update(text).digest('base64') } });
}

test('an alert signed with the wrong secret is refused and nothing is saved', async () => {
  const shop = await connected();
  await shopify({ 'order(id': () => ok({ order: order() }) }, async (calls) => {
    const res = await alert(shop, { admin_graphql_api_id: 'gid://shopify/Order/101' }, 'wrong');
    assert.equal(res.status, 401);
    assert.equal(calls.length, 0);
  });
  assert.equal(saved(shop).length, 0);
});

test('a signed alert takes the order from Shopify, not from the alert', async () => {
  const shop = await connected();
  const res = await shopify({ 'order(id': () => ok({ order: order() }) },
    () => alert(shop, { admin_graphql_api_id: 'gid://shopify/Order/101', total_price: '9999.00' }));
  assert.equal(res.status, 200);
  assert.equal(saved(shop)[0].total_cents, 4700);
});

test('an alert we cannot check against Shopify asks to be sent again', async () => {
  const shop = await connected();
  const res = await shopify({}, () => alert(shop, { admin_graphql_api_id: 'gid://shopify/Order/101' }));
  assert.equal(res.status, 503);
  const off = makeShop();
  assert.equal((await alert(off, { admin_graphql_api_id: 'gid://shopify/Order/101' })).status, 503);
});

test('money and notes for a Shopify order stay in Shopify, even if the form is forged', async () => {
  const shop = await connected();
  await pull(shop, order());
  const { id } = saved(shop)[0];
  await withFetch(async () => ({ body: {} }), async (calls) => {
    for (const [action, fields] of [['refund', {}], ['delay', { date: '2027-01-30' }], ['reply', { reply: 'cancel' }]]) {
      const res = await shop.post(`/admin/orders/${id}/${action}`, fields);
      assert.match(res.text, /Do this in Shopify/);
    }
    assert.equal(calls.length, 0);
  });
  const row = saved(shop)[0];
  assert.equal(row.status, 'new');
  assert.equal(row.delay_notice_at, null);
  const page = (await shop.req(`/admin/orders/${id}`)).text;
  assert.doesNotMatch(page, /Send her money back|It will be late|<h2>Messages/);
});

test('a late Shopify order tells her to write from Shopify', async () => {
  const shop = await connected();
  await pull(shop, order({ processedAt: '2025-01-01T00:00:00Z' }));
  const page = (await shop.req(`/admin/orders/${saved(shop)[0].id}`)).text;
  assert.match(page, /Write to your buyer from Shopify today/);
});

const made = {
  productSet: () => ok({ productSet: { product: { id: 'gid://shopify/Product/5', variants: { nodes: [{ id: 'gid://shopify/ProductVariant/7' }] } }, userErrors: [] } }),
  'publications(': () => ok({ publications: { nodes: [{ id: 'gid://shopify/Publication/1', name: 'Online Store' }] } }),
  publishablePublish: () => ok({ publishablePublish: { userErrors: [] } }),
};

test('only a live box that is not an example goes to Shopify', async () => {
  const shop = await connected();
  for (const [slug, over] of [['d', { status: 'draft' }], ['s', { is_sample: 1 }]]) {
    const p = box(shop, { slug, ...over });
    await shopify(made, async (calls) => {
      assert.equal((await publishProduct(shop.env, p, ctx.origin)).ok, false);
      assert.equal(calls.length, 0);
    });
  }
});

test('a live box is made in Shopify and its ids are kept; a half job is not called done', async () => {
  const shop = await connected();
  const p = box(shop);
  const r = await shopify(made, () => publishProduct(shop.env, p, ctx.origin));
  assert.equal(r.ok, true, r.say);
  assert.equal(shop.rows('SELECT shopify_variant_id AS v FROM products')[0].v, 'gid://shopify/ProductVariant/7');
  const half = await shopify({ ...made, publishablePublish: () => ({ status: 500, body: {} }) }, () => publishProduct(shop.env, box(shop, { slug: 'two' }), ctx.origin));
  assert.equal(half.ok, false);
  assert.match(half.say, /not on the online store yet/);
  // A shop with no Online Store channel, and a refusal from Shopify, are half jobs too.
  const noStore = await shopify({ ...made, 'publications(': () => ok({ publications: { nodes: [] } }) }, () => publishProduct(shop.env, box(shop, { slug: 'three' }), ctx.origin));
  assert.equal(noStore.ok, false);
  assert.match(noStore.say, /not on the online store yet/);
  const refused = await shopify({ ...made, publishablePublish: () => ok({ publishablePublish: { userErrors: [{ message: 'no' }] } }) }, () => publishProduct(shop.env, box(shop, { slug: 'four' }), ctx.origin));
  assert.equal(refused.ok, false);
});

test('marking it shipped tells Shopify the tracking number, and says when that failed', async () => {
  const shop = await connected();
  await pull(shop, order());
  await pull(shop, order({ id: 'gid://shopify/Order/102' }));
  const [a, b] = saved(shop);
  for (const o of [a, b]) await shop.post(`/admin/orders/${o.id}/sent`, {});
  let sent;
  const good = await shopify({
    fulfillmentOrders: () => ok({ order: { fulfillmentOrders: { nodes: [{ id: 'gid://shopify/FulfillmentOrder/3', status: 'OPEN' }] } } }),
    fulfillmentCreate: (v) => { sent = v.fulfillment; return ok({ fulfillmentCreate: { fulfillment: { id: 'f1' }, userErrors: [] } }); },
  }, () => shop.post(`/admin/orders/${a.id}/shipped`, { tracking: '1Z999' }));
  assert.match(good.text, /Shopify marked it shipped/);
  assert.equal(sent.trackingInfo.number, '1Z999');
  const bad = await shopify({}, () => shop.post(`/admin/orders/${b.id}/shipped`, { tracking: '1Z998' }));
  assert.match(bad.text, /We could not reach Shopify/);
  assert.doesNotMatch(bad.text, /Shopify marked it shipped/);
});

test('the timer asks Shopify for orders only once she has connected it', async () => {
  const run = async (shop) => {
    const waits = [];
    await worker.scheduled({}, shop.env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  };
  await withFetch(async () => ({ body: {} }), async (calls) => {
    await run(makeShop());
    assert.equal(calls.length, 0);
  });
  const shop = await connected();
  await shopify({ 'orders(first': list([order()]) }, () => run(shop));
  assert.equal(saved(shop).length, 1);
});
