// The drop list: a person joins only by ticking the box, a stop stays a stop, and the shop sends nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShop, withFetch } from './harness.js';

const list = (shop) => shop.rows('SELECT name, phone, consent_text, stopped_at FROM drop_list ORDER BY id');
const join = (shop, fields) => shop.req('/drop', { form: { name: 'Maya', phone: '(312) 555-0142', agree: '1', ...fields }, anon: true });

test('ticking the box puts her on the list with the words she agreed to, and nothing is sent', async () => {
  const shop = makeShop();
  await withFetch(() => ({ status: 500 }), async (calls) => {
    const res = await join(shop);
    assert.equal(res.status, 200);
    assert.match(res.text, /You are on the list/);
    assert.equal(calls.length, 0);
  });
  const [row] = list(shop);
  assert.equal(row.phone, '+13125550142');
  assert.match(row.consent_text, /Reply STOP to stop/);
});

test('no tick, a bad number or a web address for a name saves nothing', async () => {
  const shop = makeShop();
  for (const bad of [{ agree: '' }, { phone: '555' }, { name: 'see bad.example/x' }, { name: '' }]) {
    const res = await join(shop, bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
  }
  assert.equal(list(shop).length, 0);
});

test('a stranger cannot rename a number or put a stopped number back on', async () => {
  const shop = makeShop();
  await join(shop);
  await shop.req('/drop/stop', { form: { phone: '3125550142' }, anon: true });
  await join(shop, { name: 'Someone' });
  const rows = list(shop);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'Maya');
  assert.ok(rows[0].stopped_at);
});

test('taking a number off answers the same whether or not we have it', async () => {
  const shop = makeShop();
  await join(shop);
  const have = await shop.req('/drop/stop', { form: { phone: '3125550142' }, anon: true });
  const none = await shop.req('/drop/stop', { form: { phone: '3125550199' }, anon: true });
  assert.equal(have.status, 200);
  assert.equal(none.text, have.text);
});

test('one address cannot fill the list', async () => {
  const shop = makeShop();
  const statuses = [];
  for (let i = 0; i < 7; i += 1) statuses.push((await join(shop, { phone: `31255501${50 + i}` })).status);
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429]);
  assert.equal(list(shop).length, 5);
});

test('a shopper can stop after the join limit is reached', async () => {
  const shop = makeShop();
  for (let i = 0; i < 5; i += 1) assert.equal((await join(shop)).status, 200);
  assert.equal((await join(shop)).status, 429);

  const stop = await shop.req('/drop/stop', { form: { phone: '3125550142' }, anon: true });
  assert.equal(stop.status, 200);
  assert.ok(list(shop)[0].stopped_at);
  assert.equal((await join(shop)).status, 429);
});

test('her page gives a text she sends herself, and no text button for a stopped number', async () => {
  const shop = makeShop();
  await join(shop);
  await join(shop, { name: 'Jo', phone: '3125550143' });
  await shop.req('/drop/stop', { form: { phone: '3125550143' }, anon: true });
  await shop.signIn();
  const res = await shop.req('/admin/drop');
  assert.equal(res.status, 200);
  assert.match(res.text, /href="sms:\+13125550142\?&(amp;)?body=Hey%20Maya/);
  assert.match(res.text, /Reply%20STOP/);
  assert.doesNotMatch(res.text, /href="sms:\+13125550143/);
  assert.match(res.text, /Do not text/);
});

test('she can mark a stop and delete a row; a signed-out visitor sees no names', async () => {
  const shop = makeShop();
  await join(shop);
  const out = await shop.req('/admin/drop', { anon: true });
  assert.doesNotMatch(out.text, /Maya|3125550142/);
  await shop.signIn();
  const { id } = shop.rows('SELECT id FROM drop_list')[0];
  await shop.post('/admin/drop/stop', { id });
  assert.ok(list(shop)[0].stopped_at);
  await shop.post('/admin/drop/remove', { id });
  assert.equal(list(shop).length, 0);
});
