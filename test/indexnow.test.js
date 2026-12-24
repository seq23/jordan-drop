// The search ping is wired but OFF until the shop is set to show in search.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShop, withFetch } from './harness.js';

// Puts a box on sale the way the publish button does, and says what left the shop.
async function publish(shop) {
  await shop.signIn();
  await shop.env.DB.prepare("INSERT INTO products (slug,name,tagline,description,inside,price_cents,cost_cents,image,status,compliance,created_at) VALUES ('night-box','Night Box','For late nights','A box','Balm',2500,900,'p.jpg','draft','ok',1)").bind().run();
  const { id } = shop.rows("SELECT id FROM products WHERE slug='night-box'")[0];
  let sent = [];
  await withFetch(() => ({ status: 200, body: {} }), async (calls) => {
    await shop.post(`/admin/products/${id}/publish`);
    sent = calls.slice();
  });
  assert.equal(shop.rows('SELECT status FROM products WHERE id=?', id)[0].status, 'live', 'the box must really be on sale for this test to mean anything');
  return sent.filter((c) => String(c.url).includes('indexnow'));
}

test('while the shop is hidden from search, publishing tells no search engine and serves no key file', async () => {
  const shop = makeShop();
  assert.equal((await publish(shop)).length, 0);
  assert.equal(shop.rows("SELECT v FROM settings WHERE k='indexnow_key'").length, 0);
  // Even a shop that once showed in search, and so holds a key, serves no key file while hidden.
  await shop.env.DB.prepare("INSERT INTO settings (k, v) VALUES ('indexnow_key', ?1)").bind('a'.repeat(32)).run();
  assert.equal((await shop.req(`/${'a'.repeat(32)}.txt`, { anon: true })).status, 404);
});

test('once the shop shows in search, publishing sends the page address and the key file answers', async () => {
  const shop = makeShop({ SHOW_IN_SEARCH: 'yes' });
  const sent = await publish(shop);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://api.indexnow.org/indexnow');
  assert.equal(sent[0].method, 'POST');
  const body = JSON.parse(sent[0].body);
  assert.equal(body.host, 'shop.test');
  assert.match(body.key, /^[a-f0-9]{32}$/);
  assert.equal(body.keyLocation, `https://shop.test/${body.key}.txt`);
  assert.deepEqual(body.urlList, ['https://shop.test/p/night-box', 'https://shop.test/']);
  const file = await shop.req(`/${body.key}.txt`, { anon: true });
  assert.equal(file.status, 200);
  assert.equal(file.text, body.key);
  assert.equal((await shop.req(`/${'b'.repeat(32)}.txt`, { anon: true })).status, 404);
});

test('a search engine that is down never stops a box going on sale', async () => {
  const shop = makeShop({ SHOW_IN_SEARCH: 'yes' });
  await shop.signIn();
  await shop.env.DB.prepare("INSERT INTO products (slug,name,tagline,description,inside,price_cents,cost_cents,image,status,compliance,created_at) VALUES ('a','A','t','d','i',2500,900,'p.jpg','draft','ok',1)").bind().run();
  const { id } = shop.rows("SELECT id FROM products WHERE slug='a'")[0];
  await withFetch(() => { throw new Error('down'); }, async () => {
    const res = await shop.post(`/admin/products/${id}/publish`);
    assert.equal(res.status, 303);
  });
  assert.equal(shop.rows('SELECT status FROM products WHERE id=?', id)[0].status, 'live');
});
