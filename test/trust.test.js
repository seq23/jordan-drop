// Trust: who gets into the admin, which reviews count, and texts to friends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canReview, submitReview, markFriend, reviewsFor, searchSummary, summary } from '../src/lib/reviews.js';
import { parseList, buildText, CLOSER, MAX_TEXT } from '../src/lib/friends.js';
import { makeShop } from './harness.js';
import { makeLink } from '../src/lib/security.js';

const setup = (key, over = {}) => ({ key, email: 'owner@example.com', passcode: 'blush-123', again: 'blush-123', ...over });
const signedIn = (r) => (r.headers.get('set-cookie') || '').includes('=');
const passcodes = (shop) => shop.rows("SELECT * FROM settings WHERE k = 'passcode_hash'").length;

test('only a live setup link claims the shop, once', async () => {
  const shop = makeShop();
  for (const [key, status] of [['', 200], ['0'.repeat(64), 410], [await makeLink(shop.env, 'reset'), 410]]) {
    const r = await shop.req('/admin/setup', { form: setup(key), anon: true });
    assert.equal(r.status, status);
    assert.equal(signedIn(r), false);
    assert.equal(passcodes(shop), 0);
  }
  const key = await makeLink(shop.env, 'setup');
  assert.equal(shop.rows('SELECT * FROM links WHERE token_hash = ?', key).length, 0, 'the raw key is not stored');
  // Opening the link (a mail scanner does that too) does not use it up.
  assert.equal((await shop.req(`/admin/setup?key=${key}`, { anon: true })).status, 200);
  const made = await shop.req('/admin/setup', { form: setup(key), anon: true });
  assert.equal(made.location, '/admin/start?m=welcome');
  assert.equal(signedIn(made), true);
  assert.equal(shop.rows("SELECT v FROM settings WHERE k = 'owner_email'")[0].v, 'owner@example.com');
  shop.env.DB.raw.exec("DELETE FROM settings WHERE k = 'passcode_hash'");
  assert.equal((await shop.req('/admin/setup', { form: setup(key), anon: true })).status, 410, 'used once');
});

test('a setup link never runs out, opens as often as she taps it, and a slip does not use it up', async () => {
  const shop = makeShop();
  const key = await makeLink(shop.env, 'setup');
  const [{ expires_at: until }] = shop.rows('SELECT expires_at FROM links');
  assert.ok(until - Date.now() > 50 * 365 * 86400000, 'no 3-day limit');
  for (let i = 0; i < 5; i++) assert.equal((await shop.req(`/admin/setup?key=${key}`, { anon: true })).status, 200, 'opens every time');
  for (const over of [{ passcode: 'abc', again: 'abc' }, { again: 'other-123' }, { email: 'nope' }]) {
    assert.equal((await shop.req('/admin/setup', { form: setup(key, over), anon: true })).status, 400);
  }
  assert.equal((await shop.req(`/admin/setup?key=${key}`, { anon: true })).status, 200, 'still opens after a slip');
  shop.env.DB.raw.exec('UPDATE links SET expires_at = 1');
  assert.equal((await shop.req('/admin/setup', { form: setup(key), anon: true })).status, 410);
  assert.equal(passcodes(shop), 0);
});

test('once a passcode exists, setup cannot replace it and a wrong passcode stays out', async () => {
  const shop = makeShop();
  await shop.signIn();
  const again = await shop.req('/admin/setup', { form: setup(await makeLink(shop.env, 'setup'), { passcode: 'taken-over', again: 'taken-over' }), anon: true });
  assert.equal(again.location, '/admin/login');
  assert.equal(signedIn(again), false);
  const wrong = await shop.req('/admin/login', { form: { passcode: 'taken-over' }, anon: true });
  assert.equal(wrong.status, 403);
  assert.equal(signedIn(wrong), false);
  const right = await shop.req('/admin/login', { form: { passcode: 'blush-123' }, anon: true });
  assert.equal(right.location, '/admin');
  assert.equal(signedIn(right), true);
});

test('guessing the passcode is stopped after five tries', async () => {
  const shop = makeShop();
  await shop.signIn();
  let last;
  const seen = [];
  for (let i = 0; i < 6; i += 1) { last = await shop.req('/admin/login', { form: { passcode: `nope-${i}` }, anon: true }); seen.push(last.status); }
  assert.deepEqual(seen, [403, 403, 403, 403, 403, 429]);
  assert.equal(last.status, 429);
  const right = await shop.req('/admin/login', { form: { passcode: 'blush-123' }, anon: true });
  assert.equal(right.status, 429);
  assert.equal(signedIn(right), false);
});

test('admin pages are closed without a sign-in, and saving needs the page token and the same site', async () => {
  const shop = makeShop();
  await shop.signIn();
  for (const path of ['/admin', '/admin/orders', '/admin/money', '/admin/connections']) {
    const r = await shop.req(path, { anon: true });
    assert.equal(r.location, '/admin/login', path);
    const forged = await shop.req(path, { anon: true, headers: { cookie: 'session=made-up; admin=made-up' } });
    assert.equal(forged.location, '/admin/login', path);
  }
  const fields = { what: 'ads', amount: '10', date: '2026-01-05', csrf: shop.jar.csrf };
  assert.equal((await shop.req('/admin/money/add', { form: { ...fields, csrf: 'wrong' } })).status, 403);
  assert.equal((await shop.req('/admin/money/add', { form: fields, headers: { origin: 'https://evil.test' } })).status, 403);
  assert.equal(shop.rows('SELECT * FROM expenses').length, 0);
});

const bought = (over = {}) => ({ id: 1, items: JSON.stringify([{ id: 7, qty: 1 }]), paid_at: 1, delivered_at: 2, friend: 0, test: 0, ...over });
const words = { productId: 7, rating: 5, body: 'Cute and it came fast.', name: 'Ana' };

test('only a paid and delivered order can review, only its own items, once', async () => {
  const shop = makeShop();
  assert.equal(canReview(bought({ delivered_at: null })), false);
  assert.equal(canReview(bought({ paid_at: null })), false);
  assert.equal((await submitReview(shop.env, bought({ delivered_at: null }), words)).ok, false);
  assert.equal((await submitReview(shop.env, bought(), { ...words, productId: 8 })).ok, false);
  for (const rating of [0, 6, 4.5, 'five']) assert.equal((await submitReview(shop.env, bought(), { ...words, rating })).ok, false);
  assert.equal((await submitReview(shop.env, bought(), { ...words, body: '  ' })).ok, false);
  assert.equal((await submitReview(shop.env, bought(), words)).ok, true);
  assert.equal((await submitReview(shop.env, bought(), { ...words, rating: 1 })).ok, false);
  assert.equal(shop.rows('SELECT * FROM reviews').length, 1);
});

test('friends and test buys are labelled or hidden and never counted for search engines', async () => {
  const shop = makeShop();
  await submitReview(shop.env, bought({ id: 1 }), { ...words, rating: 2 });
  await submitReview(shop.env, bought({ id: 2, friend: 1 }), words);
  await submitReview(shop.env, bought({ id: 3 }), { ...words, friendSelf: true });
  await submitReview(shop.env, bought({ id: 4, test: 1 }), words);
  const seen = await reviewsFor(shop.env, 7);
  assert.equal(seen.length, 3);
  assert.deepEqual(searchSummary(seen), { count: 1, average: 2 });
  assert.equal(summary(seen).count, 3);
  await markFriend(shop.env, shop.rows('SELECT id FROM reviews WHERE order_id = 1')[0].id);
  assert.equal(searchSummary(await reviewsFor(shop.env, 7)).count, 0);
});

test('a friend list keeps only lines with a name and a real US number', () => {
  const { friends, bad } = parseList('Ana (901) 555-0134\nBee, +1 901 555 0199\n901 555 0100\nCee 12345\n\n');
  assert.deepEqual(friends, [{ name: 'Ana', phone: '+19015550134' }, { name: 'Bee', phone: '+19015550199' }]);
  assert.equal(bad.length, 2);
  assert.equal(parseList(Array.from({ length: 150 }, (_, i) => `Ana 901555${String(1000 + i)}`).join('\n')).friends.length, 100);
});

test('a written text keeps the greeting, our link and the no-pressure line, and drops a bad middle', () => {
  const link = 'https://shop.test/?friend=1';
  const good = buildText('Ana Lee', 'I made a little shop and thought of you.', link);
  assert.equal(good, `Hey Ana! I made a little shop and thought of you. ${link} ${CLOSER}`);
  for (const middle of ['Go to www.scam.com now', 'Get 50% off today', 'x'.repeat(MAX_TEXT), '']) {
    const text = buildText('Ana', middle, link);
    assert.equal(text, `Hey Ana! I just opened my little shop and made night-out kits. ${link} ${CLOSER}`);
    assert.ok(text.length <= MAX_TEXT);
  }
});

test('the shop stays out of search until she says go', async () => {
  const hidden = makeShop();
  for (const path of ['/', '/p/outside-box', '/links', '/shipping-returns', '/admin/setup']) {
    assert.equal((await hidden.req(path)).headers.get('x-robots-tag'), 'noindex', path);
  }
  const open = makeShop({ SHOW_IN_SEARCH: 'yes' });
  assert.equal((await open.req('/p/outside-box')).headers.get('x-robots-tag'), null);
});

test('no page carries an inline style, so the security policy never blocks our own look', async () => {
  const shop = makeShop();
  const seen = [];
  const look = async (path) => {
    const r = await shop.req(path);
    if (r.status !== 200) return;
    seen.push(path);
    assert.doesNotMatch(r.text, /<style|\sstyle=/i, path);
  };
  for (const path of ['/', '/p/outside-box', '/p/pull-up-set', '/bag', '/links', '/shipping-returns', '/contact', '/admin/setup']) await look(path);
  await shop.signIn();
  for (const page of ['', '/research', '/products', '/orders', '/messages', '/friends', '/reviews', '/suppliers', '/connections', '/money', '/settings', '/start', '/more']) await look(`/admin${page}`);
  assert.ok(seen.length >= 20, `only ${seen.length} pages opened: ${seen.join(' ')}`);
});
