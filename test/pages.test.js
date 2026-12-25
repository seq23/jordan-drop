// Every screen she can open draws, and none of them open without her passcode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeShop } from './harness.js';
import { saveSecret } from '../src/lib/security.js';
import { LEGAL_PATHS } from '../src/pages/legal.js';

const ADMIN = ['/admin', '/admin/research', '/admin/products', '/admin/orders', '/admin/messages',
  '/admin/friends', '/admin/reviews', '/admin/suppliers', '/admin/connections', '/admin/money', '/admin/settings', '/admin/start', '/admin/more', '/admin/guide'];
const SHOP = ['/', '/p/outside-box', '/bag', '/links', ...LEGAL_PATHS.map((p) => '/' + p)];

test('every shop page draws', async () => {
  const shop = makeShop();
  const bad = [];
  for (const path of SHOP) {
    const res = await shop.req(path);
    if (res.status !== 200 || !res.text.includes('<main')) bad.push(`${path} ${res.status}`);
  }
  assert.deepEqual(bad, []);
});

test('every admin page draws when she is signed in', async () => {
  const shop = makeShop();
  await shop.signIn();
  assert.ok(shop.jar.csrf, 'signed in');
  const bad = [];
  for (const path of ADMIN) {
    const res = await shop.req(path);
    if (res.status !== 200 || !res.text.includes('<h1') || res.text.includes('[object ')) bad.push(`${path} ${res.status}`);
  }
  assert.deepEqual(bad, []);
});

test('a stranger sees no admin page', async () => {
  const shop = makeShop();
  await shop.signIn();
  for (const path of ADMIN) {
    const res = await shop.req(path, { anon: true });
    assert.equal(res.status, 303, path);
    assert.match(res.location, /^\/admin\/(login|setup)$/, path);
  }
});

// At desktop width .product is two columns: a picture and one column of words. A third child drops
// headings beside the wrong text.
test('the product page is one picture and one column of words', async () => {
  const shop = makeShop();
  const article = (await shop.req('/p/outside-box')).text.match(/<article class="product">([\s\S]*?)<\/article>/)[1];
  const rest = article.replace(/<figure[\s\S]*?<\/figure>/, '').trim();
  assert.ok(rest.startsWith('<div class="details">') && rest.endsWith('</div>'), rest.slice(0, 120));
});

test('the bottom bar gives each label the room it needs, so five fit on a 320 px phone', () => {
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css.match(/^\.tabs\{[^}]*\}/m)[0], /grid-template-columns:repeat\(5,auto\)/);
});

test('the Set up guide is linked from Home, More and Connections, and every link in it opens', async () => {
  const shop = makeShop();
  await shop.signIn();
  for (const path of ['/admin', '/admin/more', '/admin/connections']) {
    assert.match((await shop.req(path)).text, /<main>[\s\S]*href="\/admin\/guide"/, path);
  }
  const guide = (await shop.req('/admin/guide')).text;
  const main = guide.slice(guide.indexOf('<main>'));
  const links = [...main.matchAll(/href="(\/admin[^"]*)"/g)].map((m) => m[1]);
  for (const want of ['/admin/start?open=stripe', '/admin/settings', '/admin/research', '/admin/friends']) assert.ok(links.includes(want), want);
  for (const path of links) assert.equal((await shop.req(path)).status, 200, path);
});

test('the guide only promises a reset email when the shop can send one', async () => {
  const shop = makeShop();
  await shop.signIn();
  assert.match((await shop.req('/admin/guide')).text, /data-reset="off"/);
  await saveSecret(shop.env, 'resend_key', 're_test_guide');
  await saveSecret(shop.env, 'email_from', 'DOLLED <shop@example.com>');
  assert.match((await shop.req('/admin/guide')).text, /data-reset="on"/);
});

test('the welcome email has exactly one place for her setup link', () => {
  const mail = readFileSync(new URL('../docs/welcome-email.md', import.meta.url), 'utf8');
  assert.equal(mail.split('{{SETUP_LINK}}').length - 1, 1);
});
