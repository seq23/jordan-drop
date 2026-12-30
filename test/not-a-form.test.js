// A bot's bare POST, or an upload cut off half way, is turned away politely: never a 500.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShop } from './harness.js';

const bytes = (s) => new TextEncoder().encode(s);
const NOT_FORMS = {
  'nothing at all': {},
  'bytes with no content type': { body: bytes('phone=2025550142') },
  'plain words': { body: 'phone=2025550142', headers: { 'content-type': 'text/plain' } },
  'JSON': { body: '{"phone":"2025550142"}', headers: { 'content-type': 'application/json' } },
  'a broken upload': { body: 'half of it', headers: { 'content-type': 'multipart/form-data; boundary=x' } },
};

async function refuses(shop, path, anon) {
  for (const [what, sent] of Object.entries(NOT_FORMS)) {
    const res = await shop.req(path, { method: 'POST', anon, ...sent });
    assert.equal(res.status, 400, `${path}, ${what}: ${res.status}`);
  }
}

test('shop pages: a POST that is not a form is a 400', async () => {
  const shop = makeShop();
  for (const path of ['/drop/stop', '/drop', '/bag/add', '/checkout', '/order/1', `/review/${'a'.repeat(32)}`, '/no-such-page']) await refuses(shop, path, true);
  assert.deepEqual(shop.rows('SELECT * FROM drop_list'), []);
});

test('the door: a POST that is not a form is a 400', async () => {
  const shop = makeShop();
  await refuses(shop, '/admin/setup', true);
  await shop.signIn();
  for (const path of ['/admin', '/admin/login', '/admin/forgot', '/admin/reset', '/admin/settings']) await refuses(shop, path, true);
});

test('signed in: a POST that is not a form is a 400', async () => {
  const shop = makeShop();
  await shop.signIn();
  for (const path of ['/admin', '/admin/logout', '/admin/settings']) await refuses(shop, path, false);
  assert.equal((await shop.req('/admin')).status, 200, 'she is still signed in');
});
