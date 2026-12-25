// Forgot passcode: who gets a link, what it can do, and what is kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShop } from './harness.js';
import { saveSecret, makeLink } from '../src/lib/security.js';

const signedIn = (r) => (r.headers.get('set-cookie') || '').includes('=');

// A shop with email connected; `sent` collects what Resend was asked to send.
async function mailShop(t, extra) {
  const shop = makeShop(extra);
  await shop.signIn();
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return Response.json({ id: 'mail_1' }); };
  t.after(() => { globalThis.fetch = real; });
  await saveSecret(shop.env, 'resend_key', 're_test_x');
  await saveSecret(shop.env, 'email_from', 'DOLLED <shop@example.com>');
  return { shop, sent };
}
const ask = (shop, email, ip = '203.0.113.9') => shop.req('/admin/forgot', { form: { email }, anon: true, headers: { 'cf-connecting-ip': ip } });
const keyIn = (mail) => mail.text.match(/reset\?key=([0-9a-f]{64})/)[1];

test('the reply is the same for any address, and only the shop email gets a link', async (t) => {
  const { shop, sent } = await mailShop(t);
  const wrong = await ask(shop, 'someone@example.com');
  assert.equal(sent.length, 0);
  const right = await ask(shop, ' Owner@Example.com ');
  assert.equal(right.status, wrong.status);
  assert.equal(right.text, wrong.text);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to, ['owner@example.com']);
  assert.match(sent[0].text, /https:\/\/shop\.test\/admin\/reset\?key=/);
});

test('the link is never kept: not in the outbox, not as itself in the database', async (t) => {
  const { shop, sent } = await mailShop(t);
  await ask(shop, 'owner@example.com');
  const key = keyIn(sent[0]);
  const rows = shop.rows('SELECT * FROM outbox');
  assert.equal(rows.length, 1);
  assert.equal(JSON.stringify(rows).includes(key), false);
  assert.equal(JSON.stringify(shop.rows('SELECT * FROM links')).includes(key), false);
});

test('a reset link works once, within an hour, and signs every phone out', async (t) => {
  const { shop, sent } = await mailShop(t);
  await ask(shop, 'owner@example.com');
  const key = keyIn(sent[0]);
  const [{ expires_at: until }] = shop.rows('SELECT expires_at FROM links');
  assert.ok(Math.abs(until - Date.now() - 3600000) < 60000);
  const oldPhone = () => shop.req('/admin');
  // She guesses wrong until the door locks, which is exactly when she asks for a reset.
  for (let i = 0; i < 6; i++) await shop.req('/admin/login', { form: { passcode: 'wrong-guess' }, anon: true });
  assert.equal((await shop.req('/admin/login', { form: { passcode: 'blush-123' }, anon: true })).status, 429);
  assert.equal((await oldPhone()).status, 200);
  assert.equal((await shop.req(`/admin/reset?key=${key}`, { anon: true })).status, 200);
  assert.equal((await shop.req(`/admin/reset?key=${key}`)).status, 200, 'a signed-in phone can open it too');
  assert.equal((await shop.req('/admin/reset', { form: { key, passcode: 'new-pass', again: 'new-pas' }, anon: true })).status, 400);
  const done = await shop.req('/admin/reset', { form: { key, passcode: 'new-pass', again: 'new-pass' }, anon: true });
  assert.equal(done.location, '/admin/login?m=reset');
  assert.equal(signedIn(done), false);
  assert.equal((await oldPhone()).location, '/admin/login');
  assert.equal((await shop.req('/admin/reset', { form: { key, passcode: 'again-pass', again: 'again-pass' }, anon: true })).status, 410);
  assert.equal((await shop.req('/admin/login', { form: { passcode: 'new-pass' }, anon: true })).location, '/admin');
  assert.equal((await shop.req('/admin/login', { form: { passcode: 'blush-123' }, anon: true })).status, 403);
  assert.equal(sent.at(-1).subject, 'Your DOLLED passcode was changed');
  assert.equal(sent.at(-1).text.includes('key='), false);
});

test('two saves at the same moment with one reset link: only one of them works', async (t) => {
  const { shop, sent } = await mailShop(t);
  await ask(shop, 'owner@example.com');
  const key = keyIn(sent[0]);
  const save = (passcode) => shop.req('/admin/reset', { form: { key, passcode, again: passcode }, anon: true });
  const both = await Promise.all([save('first-pass'), save('other-pass')]);
  assert.deepEqual(both.map((r) => (r.location === '/admin/login?m=reset' ? 'worked' : r.status)).sort(), [410, 'worked']);
});

test('an old or setup link cannot reset, and the pages send no address onward', async (t) => {
  const { shop, sent } = await mailShop(t);
  await ask(shop, 'owner@example.com');
  const key = keyIn(sent[0]);
  shop.env.DB.raw.exec('UPDATE links SET expires_at = 1');
  assert.equal((await shop.req(`/admin/reset?key=${key}`, { anon: true })).status, 410);
  const setupKey = await makeLink(shop.env, 'setup');
  const r = await shop.req('/admin/reset', { form: { key: setupKey, passcode: 'new-pass', again: 'new-pass' }, anon: true });
  assert.equal(r.status, 410);
  assert.equal(r.headers.get('referrer-policy'), 'same-origin');
});

test('asking again and again is stopped, from one place and in total', async (t) => {
  const { shop, sent } = await mailShop(t);
  for (let i = 0; i < 5; i++) assert.equal((await ask(shop, 'owner@example.com')).status, 200);
  assert.equal((await ask(shop, 'owner@example.com')).status, 429);
  assert.equal(sent.length, 3, 'at most 3 reset emails in 15 minutes');
  assert.equal((await ask(shop, 'owner@example.com', '198.51.100.7')).status, 200);
  assert.equal(sent.length, 3);
});

test('another site cannot post the forgot or reset form', async (t) => {
  const { shop, sent } = await mailShop(t);
  const r = await shop.req('/admin/forgot', { form: { email: 'owner@example.com' }, anon: true, headers: { origin: 'https://elsewhere.example' } });
  assert.equal(r.status, 403);
  assert.equal(sent.length, 0);
});

test('with email not connected the page says so and makes no link', async () => {
  const shop = makeShop();
  await shop.signIn();
  const form = await shop.req('/admin/forgot', { anon: true });
  assert.match(form.text, /cannot send email yet/);
  const r = await ask(shop, 'owner@example.com');
  assert.match(r.text, /No email was sent/);
  assert.equal(shop.rows('SELECT * FROM links').length, 0);
});

test('changing the sign-in email needs the passcode and ends unused links', async (t) => {
  const { shop, sent } = await mailShop(t);
  await ask(shop, 'owner@example.com');
  const change = (passcode) => shop.post('/admin/settings/email', { owner_email: 'new@example.com', passcode });
  assert.equal((await change('nope-nope')).status, 403);
  assert.equal(shop.rows("SELECT v FROM settings WHERE k = 'owner_email'")[0].v, 'owner@example.com');
  await change('blush-123');
  assert.equal(shop.rows("SELECT v FROM settings WHERE k = 'owner_email'")[0].v, 'new@example.com');
  assert.equal((await shop.req(`/admin/reset?key=${keyIn(sent[0])}`, { anon: true })).status, 410);
});
