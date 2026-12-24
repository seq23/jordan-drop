// TikTok Shop: the file only ever holds real boxes that are on sale, and nothing typed
// into a box name can turn into a spreadsheet formula.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShop } from './harness.js';
import { csvCell, tiktokCsv } from '../src/admin/tiktok.js';

async function add(shop, fields) {
  const p = { slug: 'x', name: 'Box', status: 'live', is_sample: 0, price_cents: 2500, image: '', ...fields };
  const cols = Object.keys(p);
  await shop.env.DB.prepare(`INSERT INTO products (${cols.join(", ")}, created_at) VALUES (${cols.map(() => "?").join(", ")}, 1)`)
    .bind(...cols.map((c) => p[c])).run();
}

async function shopWithBoxes() {
  const shop = makeShop();
  await shop.signIn();
  await add(shop, { slug: 'real', name: 'Night Box', description: 'For late nights.', image: 'p/real.jpg' });
  await add(shop, { slug: 'practice', name: 'Practice Box', is_sample: 1 });
  await add(shop, { slug: 'draft', name: 'Draft Box', status: 'draft' });
  return shop;
}

test('the file holds real boxes on sale, never a practice box or a draft', async () => {
  const shop = await shopWithBoxes();
  const res = await shop.req('/admin/tiktok.csv');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/csv/);
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="tiktok-shop.csv"');
  assert.match(res.text, /"Night Box"/);
  assert.match(res.text, /"25\.00"/);
  assert.match(res.text, /"https:\/\/shop\.test\/img\/p\/real\.jpg"/);
  assert.doesNotMatch(res.text, /Practice Box|Draft Box/);
  const page = await shop.req('/admin/tiktok');
  assert.match(page.text, /Night Box/);
  assert.doesNotMatch(page.text, /Practice Box|Draft Box/);
});

test('a signed-out visitor gets no file and no box list', async () => {
  const shop = await shopWithBoxes();
  for (const path of ['/admin/tiktok', '/admin/tiktok.csv']) {
    const res = await shop.req(path, { anon: true });
    assert.doesNotMatch(res.text, /Night Box/);
    assert.ok(!res.headers.get('content-disposition'), path);
  }
});

test('with no real box the page says so and offers no file', async () => {
  const shop = makeShop();
  await shop.signIn();
  await add(shop, { slug: 'practice', name: 'Practice Box', is_sample: 1 });
  const page = await shop.req('/admin/tiktok');
  assert.match(page.text, /Practice boxes are left out/);
  assert.doesNotMatch(page.text, /tiktok\.csv/);
});

test('a box name that looks like a formula stays text in the file', () => {
  assert.equal(csvCell('=HYPERLINK("http://bad")'), '"\'=HYPERLINK(""http://bad"")"');
  for (const start of ['+', '-', '@']) assert.equal(csvCell(`${start}1`), `"'${start}1"`);
  assert.equal(csvCell('Glow, "Up"\nBox'), '"Glow, ""Up""\nBox"');
  const csv = tiktokCsv([{ name: '=1+1', slug: 's', price_cents: 100, image: null }], 'https://shop.test');
  assert.match(csv, /\r\n"'=1\+1",/);
});

test('a drawing is not sent as the photo of a box, and the page says it needs real photos', async () => {
  const shop = makeShop();
  await shop.signIn();
  await add(shop, { slug: 'drawn', name: 'Drawn Box', image: '/art/box.svg' });
  const res = await shop.req('/admin/tiktok.csv');
  assert.match(res.text, /"Drawn Box"/);
  assert.doesNotMatch(res.text, /\/art\//);
  assert.match((await shop.req('/admin/tiktok')).text, /real photos/);
});
