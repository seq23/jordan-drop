// CJ: TEST orders only. Nothing a caller does can make it send a real one, a failed or
// silent CJ is never called sent, and a test never moves the shop order on.
// CJ is faked with replies in the shape of its API 2.0; nothing here talks to a real account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShop, withFetch } from './harness.js';
import { step, saveStep } from '../src/lib/providers.js';
import { sendCjTest, usAddress } from '../src/lib/cj.js';
import { addressText, getOrder } from '../src/lib/orders.js';

const KEY = 'CJUserNum@api@' + 'a'.repeat(32);
const ctx = { origin: 'https://shop.test', settings: {} };
const ADDRESS = addressText({ line1: '1 Test St', line2: 'Apt 2', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' });
const ok = (data) => ({ body: { code: 200, result: true, message: 'Success', data } });
const no = (message) => ({ body: { code: 1600000, result: false, message, data: null } });
const down = { status: 500, body: {} };

const CJ = {
  'authentication/getAccessToken': () => ok({ accessToken: 'token-1' }),
  'product/query': () => ok({ pid: 'p1', variants: [{ vid: 'vid-other', variantSku: 'CJBOX-Red' }, { vid: 'vid-9', variantSku: 'CJBOX-Black' }] }),
  'logistic/freightCalculate': () => ok([{ logisticName: 'USPS Priority', logisticPrice: 9.5 }, { logisticName: 'USPS Ground', logisticPrice: 4.2 }]),
  'shopping/order/createOrderV3': () => ok({ orderId: 'CJ-TEST-77', orderStatus: 'CREATED' }),
};

async function cj(routes, work) {
  return withFetch(async (method, url) => {
    const hit = Object.keys(routes).find((k) => url.pathname.endsWith(`/v1/${k}`));
    return hit ? routes[hit](url) : down;
  }, work);
}

async function shopWithOrder({ test: practice = 1, code = 'CJBOX-Black', address = ADDRESS, status = 'new', connect = true } = {}) {
  const shop = makeShop({ STRIPE_SECRET_KEY: 'sk_test_abc', CJ_GAP_MS: '0' });
  await shop.signIn();
  if (connect) {
    const saved = await cj(CJ, () => saveStep(shop.env, step('cj'), { cj_key: KEY }, ctx));
    assert.equal(saved.ok, true, saved.say);
  }
  shop.env.DB.raw.prepare("INSERT INTO products (slug,name,price_cents,cost_cents,status,cj_vid,created_at) VALUES ('night-box','Night Box',4200,1500,'live',?,1)").run(code);
  const id = shop.rows('SELECT id FROM products WHERE slug = ?', 'night-box')[0].id;
  shop.env.DB.raw.prepare("INSERT INTO orders (token,status,items,subtotal_cents,shipping_cents,total_cents,name,phone,address,paid_at,test,created_at,updated_at) VALUES ('t1',?,?,4200,500,4700,'Test Buyer','+15125550100',?,1000,?,1000,1000)")
    .run(status, JSON.stringify([{ id, name: 'Night Box', qty: 2 }]), address, practice);
  const order = () => getOrder(shop.env, 1);
  return { shop, order };
}

const bodies = (calls, end) => calls.filter((c) => c.url.includes(end)).map((c) => JSON.parse(c.body));

test('a practice order goes to CJ as a TEST order only, and the shop order does not move', async () => {
  const { shop, order } = await shopWithOrder();
  await cj(CJ, async (calls) => {
    const r = await sendCjTest(shop.env, await order());
    assert.equal(r.ok, true, r.say);
    const [made] = bodies(calls, 'createOrderV3');
    assert.equal(made.isSandbox, 1);
    assert.equal(made.logisticName, 'USPS Ground', 'the cheapest way');
    assert.deepEqual(made.products, [{ vid: 'vid-9', quantity: 2 }]);
    assert.equal(made.shippingAddress, '1 Test St');
    assert.equal(made.shippingAddress2, 'Apt 2');
    assert.equal(made.shippingCity, 'Austin');
    assert.equal(made.shippingProvince, 'TX');
    assert.equal(made.shippingZip, '78701');
    assert.equal(made.shippingCustomerName, 'Test Buyer');
    assert.ok(calls.every((c) => !/payBalance|createOrderV2|confirmOrder/.test(c.url)), 'nothing that pays or confirms');
  });
  assert.equal((await order()).status, 'new');
  assert.equal((await order()).cj_test_ref, 'CJ-TEST-77');
  await cj(CJ, async (calls) => {
    const again = await sendCjTest(shop.env, await order());
    assert.equal(again.ok, false);
    assert.equal(calls.length, 0);
  });
});

test('a real order, a shipped order or no CJ key never reaches CJ, even when asked directly', async () => {
  for (const [over, words] of [[{ test: 0 }, /real order/], [{ status: 'shipped' }, /new order/], [{ connect: false }, /Connect CJ/]]) {
    const { shop } = await shopWithOrder(over);
    await cj(CJ, async (calls) => {
      const res = await shop.post('/admin/orders/1/cj-test');
      assert.match(res.text, words);
      assert.equal(calls.length, 0, JSON.stringify(over));
    });
  }
});

test('a missing item code or an address we cannot read sends nothing', async () => {
  for (const [over, words] of [[{ code: '' }, /CJ item code/], [{ address: '10 Downing Street\nLondon' }, /cannot read this address/]]) {
    const { shop, order } = await shopWithOrder(over);
    await cj(CJ, async (calls) => {
      const r = await sendCjTest(shop.env, await order());
      assert.equal(r.ok, false);
      assert.match(r.say, words);
      assert.equal(calls.length, 0);
    });
  }
  assert.equal(usAddress(''), null);
  assert.equal(usAddress('Austin, TX 78701'), null, 'no street');
  assert.equal(usAddress('1 Test St\nAustin, TX 78701-1234').zip, '78701-1234');
});

test('when CJ says no or says nothing, it is never called sent', async () => {
  const cases = [
    ['the key', { 'authentication/getAccessToken': () => no('wrong key') }, /did not take your key/, false],
    ['silent sign-in', { 'authentication/getAccessToken': () => down }, /did not answer/, false],
    ['unknown code', { 'product/query': () => ok({ variants: [{ vid: 'x', variantSku: 'OTHER' }] }) }, /does not know the item code/, false],
    ['silent lookup', { 'product/query': () => down }, /did not answer/, false],
    ['no way to ship', { 'logistic/freightCalculate': () => ok([]) }, /no way to ship/, false],
    ['silent freight', { 'logistic/freightCalculate': () => down }, /did not answer/, false],
    ['refused order', { 'shopping/order/createOrderV3': () => no('Balance rule') }, /did not take the test order\. CJ said: Balance rule/, true],
    ['silent order', { 'shopping/order/createOrderV3': () => down }, /we do not know/, true],
  ];
  for (const [name, broken, words, reachedOrder] of cases) {
    const { shop, order } = await shopWithOrder();
    await cj({ ...CJ, ...broken }, async (calls) => {
      const r = await sendCjTest(shop.env, await order());
      assert.equal(r.ok, false, name);
      assert.match(r.say, words, name);
      assert.equal(bodies(calls, 'createOrderV3').length > 0, reachedOrder, name);
    });
    assert.equal((await order()).cj_test_ref, '', name);
  }
});

test('CJ China stock is asked for only when there is no US way, and a busy CJ is asked once more', async () => {
  const { shop, order } = await shopWithOrder();
  let busy = 0;
  await cj({
    ...CJ,
    'authentication/getAccessToken': () => (busy++ ? ok({ accessToken: 'token-1' }) : { status: 429, body: {} }),
    'logistic/freightCalculate': () => ok([]),
  }, async (calls) => {
    await sendCjTest(shop.env, await order());
    assert.deepEqual(bodies(calls, 'freightCalculate').map((b) => b.startCountryCode), ['US', 'CN']);
    assert.equal(bodies(calls, 'getAccessToken').length, 2);
  });
});

test('the order page offers the test only on a practice order, and the item code is saved with the box', async () => {
  const { shop } = await shopWithOrder({ code: '' });
  let page = (await shop.req('/admin/orders/1')).text;
  assert.match(page, /First add a CJ item code/);
  assert.doesNotMatch(page, /cj-test/);
  const id = shop.rows('SELECT id FROM products WHERE slug = ?', 'night-box')[0].id;
  await shop.post(`/admin/products/${id}/save`, { name: 'Night Box', price: '42', cost: '15', cj_vid: ' CJBOX-Black ' });
  assert.equal(shop.rows('SELECT cj_vid FROM products WHERE id = ?', id)[0].cj_vid, 'CJBOX-Black');
  page = (await shop.req('/admin/orders/1')).text;
  assert.match(page, /action="\/admin\/orders\/1\/cj-test"/);
  shop.env.DB.raw.prepare('UPDATE orders SET test = 0').run();
  assert.doesNotMatch((await shop.req('/admin/orders/1')).text, /cj-test|Try it with CJ/);
});
