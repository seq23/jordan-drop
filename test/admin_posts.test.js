// Every button in her admin that changes something: what it does, and that nobody else can press it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShop, withFetch } from './harness.js';
import { createPending, markPaid, getOrder } from '../src/lib/orders.js';
import { readSecret, saveSecret } from '../src/lib/security.js';

const ADDRESS = { line1: '1 A St', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' };
const ok = async () => ({ body: {} });

async function shopIn(extra = {}) {
  const shop = makeShop({ STRIPE_SECRET_KEY: 'sk_test_x', ...extra });
  await shop.signIn();
  return shop;
}

async function paidOrder(shop, n = 1) {
  const lines = [{ id: 1, qty: 1, name: 'Night Kit', slug: 'night-kit', price_cents: 4200, cost_cents: 1500, ship_days_min: 2, ship_days_max: 5 }];
  const made = await createPending(shop.env, { lines, subtotal: 4200, shipping: 0, total: 4200 }, { friend: false, test: true });
  shop.env.DB.raw.prepare('UPDATE orders SET stripe_session_id = ? WHERE id = ?').run(`cs_admin_${n}`, made.id);
  await markPaid(shop.env, { id: `cs_admin_${n}`, payment_status: 'paid', metadata: { order_id: String(made.id) }, amount_total: 4200, payment_intent: `pi_admin_${n}`, customer_details: { email: 'buyer@example.com', name: 'TEST Buyer', address: ADDRESS } }, Date.now());
  return made.id;
}

const one = (shop, sql, ...args) => shop.rows(sql, ...args)[0];
const setting = (shop, key) => one(shop, 'SELECT v FROM settings WHERE k=?', key)?.v;
const moved = (res, to) => { assert.equal(res.status, 303, res.text.slice(0, 300)); assert.ok(res.location.startsWith(to), `${res.location} is not ${to}`); };
const says = (res, words) => assert.ok(res.text.includes(words), `page does not say "${words}"`);

test('start list: the box step is ticked and unticked', async () => {
  const shop = await shopIn();
  moved(await shop.post('/admin/start/mark', { step: 'box', done: '1' }), '/admin/start');
  assert.equal(setting(shop, 'step_box'), '1');
  moved(await shop.post('/admin/start/mark', { step: 'box', done: '' }), '/admin/start');
  assert.equal(setting(shop, 'step_box'), '');
});

test('settings: details save, bad prices save nothing', async () => {
  const shop = await shopIn();
  const fields = { store_name: 'Night Shop', owner_name: 'Jordan', contact_email: 'shop@example.com', business_address: 'PO Box 1', business_state: 'TX', shipping: '5.95', free: '60' };
  moved(await shop.post('/admin/settings/save', fields), '/admin/settings');
  assert.equal(setting(shop, 'store_name'), 'Night Shop');
  assert.equal(Number(setting(shop, 'shipping_cents')), 595);
  const bad = await shop.post('/admin/settings/save', { ...fields, store_name: 'Other', shipping: 'five' });
  assert.equal(bad.status, 400);
  assert.equal(setting(shop, 'store_name'), 'Night Shop');
});

test('passcode: a wrong old one changes nothing, the right one does', async () => {
  const shop = await shopIn();
  const hash = () => JSON.stringify(shop.rows("SELECT * FROM settings WHERE k LIKE 'passcode%' ORDER BY k"));
  const before = hash();
  await shop.post('/admin/settings/passcode', { old: 'wrong-one', new: 'satin-456', again: 'satin-456' });
  assert.equal(hash(), before);
  await shop.post('/admin/settings/passcode', { old: 'blush-123', new: 'satin-456', again: 'satin-456' });
  assert.notEqual(hash(), before);
});

test('log out: the old cookie stops working', async () => {
  const shop = await shopIn();
  const cookie = shop.jar.cookie;
  moved(await shop.post('/admin/logout'), '/admin/login');
  const res = await shop.req('/admin/orders', { headers: { cookie }, anon: true });
  moved(res, '/admin/login');
});

test('connections: each key is saved only when it looks right, tested live, and forgotten', async () => {
  const shop = await shopIn({ STRIPE_SECRET_KEY: undefined });
  await shop.post('/admin/settings/save', { store_name: 'Night Shop', owner_name: 'Jordan', contact_email: 'shop@example.com', shipping: '5', free: '60' });
  const save = (fields) => shop.post('/admin/connections/save', fields);
  await withFetch(async (method, url) => {
    if (url.pathname === '/v1/messages') return { body: { content: [{ type: 'text', text: 'ready' }] } };
    if (url.pathname === '/v1/webhook_endpoints' && method === 'POST') return { body: { id: 'we_1', secret: 'whsec_madeForTest1' } };
    if (url.pathname === '/v1/webhook_endpoints') return { body: { data: [] } };
    return { body: { livemode: false, id: 'em_1' } };
  }, async (calls) => {
    assert.equal((await save({ what: 'stripe', stripe_secret: 'pk_test_abcdefgh1' })).status, 400);
    assert.equal(await readSecret(shop.env, 'stripe_secret'), '');
    says(await save({ what: 'stripe', stripe_secret: 'sk_test_abcdefgh1' }), 'Stripe works');
    assert.equal(await readSecret(shop.env, 'stripe_secret'), 'sk_test_abcdefgh1');
    moved(await save({ what: 'webhook', stripe_webhook: 'whsec_handPasted1' }), '/admin/start?open=stripe');
    assert.equal(await readSecret(shop.env, 'stripe_webhook'), 'whsec_handPasted1');
    says(await save({ what: 'claude', claude_key: 'sk-ant-abcdefgh1' }), 'Claude works');
    says(await save({ what: 'resend', resend_key: 're_abcdefgh1' }), 'Sent. Look in');
    says(await save({ what: 'domain', email_from: 'hello@example.com' }), 'Sent. Look in');
    const seen = calls.length;
    says(await shop.post('/admin/connections/test', { what: 'stripe' }), 'Stripe works');
    says(await shop.post('/admin/connections/test', { what: 'claude' }), 'Claude works');
    says(await shop.post('/admin/connections/test', { what: 'resend' }), 'Sent. Look in');
    says(await shop.post('/admin/connections/test', { what: 'domain' }), 'Sent. Look in');
    assert.equal(calls.length, seen + 4, 'each Test button makes one live call');
  });
  await withFetch(async () => ({ status: 401, body: { error: { message: 'bad key' } } }), async () => {
    for (const [what, words] of [['stripe', 'Stripe did not take that key'], ['claude', 'Claude did not work'], ['resend', 'It did not send'], ['domain', 'It did not send']]) {
      const res = await shop.post('/admin/connections/test', { what });
      says(res, words);
      assert.equal(res.status, 400);
    }
  });
  // The order link was pasted by hand, so only she can take it out of Stripe: Remove says so.
  for (const what of ['stripe', 'claude', 'resend', 'domain']) moved(await shop.post('/admin/connections/forget', { what }), `/admin/start?open=${what}&m=${what === 'stripe' ? 'linkleft' : 'forgot'}`);
  for (const name of ['stripe_secret', 'stripe_webhook', 'claude_key', 'resend_key', 'email_from']) assert.equal(await readSecret(shop.env, name), '', name);
});

test('find ideas: the helper failing says so; a working one saves picks she can add or pass', async () => {
  const shop = await shopIn();
  says(await shop.post('/admin/research/find', { topic: 'clips' }), 'No new ideas this time');
  assert.equal(shop.rows("SELECT * FROM research_picks WHERE source <> 'starter'").length, 0);
  const idea = (name) => ({ name, search_term: name, cost_usd: 8, price_usd: 29, us_ship_days: 5, saturation: 'low', compliance: 'ok', why: 'Easy.' });
  shop.env.AI = { async run() { return { response: { ideas: [idea('Clip set'), idea('Mirror')] } }; } };
  says(await shop.post('/admin/research/find', { topic: 'clips' }), '2 new ideas');
  const [a, b] = ['Clip set', 'Mirror'].map((name) => one(shop, 'SELECT id FROM research_picks WHERE name=?', name));
  moved(await shop.post('/admin/research/pass', { id: String(a.id) }), '/admin/research');
  assert.equal(one(shop, 'SELECT state FROM research_picks WHERE id=?', a.id).state, 'passed');
  const added = await shop.post('/admin/research/add', { id: String(b.id) });
  moved(added, '/admin/products/');
  assert.equal(one(shop, "SELECT status FROM products WHERE name='Mirror'").status, 'draft');
});

test('products: new, save, write, publish, hide, remove', async () => {
  const shop = await shopIn();
  const made = await shop.post('/admin/products/new');
  moved(made, '/admin/products/');
  const at = made.location.split('?')[0];
  const id = Number(at.split('/').pop());
  const row = () => one(shop, 'SELECT * FROM products WHERE id=?', id);
  says(await shop.post(`${at}/write`), 'First add what is inside');
  says(await shop.post(`${at}/publish`), 'Some parts are missing');
  assert.equal(row().status, 'draft');
  const fields = { name: 'Night Kit', description: 'A kit.', inside: 'Clip, mirror', price: '42', cost: '15', ship_days_min: '2', ship_days_max: '5', checked: '1', in_stock: '1', supplier_url: 'https://example.com/x' };
  moved(await shop.post(`${at}/save`, fields), at);
  assert.equal(row().price_cents, 4200);
  shop.env.AI = { async run() { return { response: { tagline: 'Go out ready', description: 'Clip and mirror for your night.', who_for: 'For nights out.' } }; } };
  says(await shop.post(`${at}/write`), 'Written.');
  assert.equal(row().tagline, 'Go out ready');
  moved(await shop.post(`${at}/publish`), at);
  assert.equal(row().status, 'live');
  moved(await shop.post(`${at}/hide`), at);
  assert.equal(row().status, 'draft');
  moved(await shop.post(`${at}/remove`), '/admin/products');
  assert.equal(row().status, 'archived');
});

test('orders: sent, shipped, delivered and late each move the order', async () => {
  const shop = await shopIn();
  const id = await paidOrder(shop);
  const at = `/admin/orders/${id}`;
  // A real paid order opens, with her buyer's address ready to copy to the supplier.
  says(await shop.req(at), 'TEST Buyer\n1 A St\nAustin, TX 78701');
  moved(await shop.post(`${at}/sent`, { ref: 'CJ-1' }), at);
  const sent = await getOrder(shop.env, id);
  assert.deepEqual([sent.status, sent.supplier_ref], ['sent', 'CJ-1']);
  const late = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
  says(await shop.post(`${at}/delay`, { date: late }), 'Saved.');
  assert.ok((await getOrder(shop.env, id)).revised_by);
  moved(await shop.post(`${at}/reply`, { reply: 'keep' }), at);
  says(await shop.post(`${at}/shipped`, { tracking: '1Z999' }), 'Marked as shipped');
  assert.equal((await getOrder(shop.env, id)).tracking, '1Z999');
  moved(await shop.post(`${at}/delivered`), at);
  assert.equal((await getOrder(shop.env, id)).status, 'delivered');
});

test('orders: refund sends the money back once', async () => {
  const shop = await shopIn();
  const id = await paidOrder(shop);
  await withFetch(async () => ({ body: { id: 're_1', status: 'succeeded' } }), async (calls) => {
    moved(await shop.post(`/admin/orders/${id}/refund`), `/admin/orders/${id}`);
    assert.equal((await getOrder(shop.env, id)).status, 'refunded');
    await shop.post(`/admin/orders/${id}/refund`);
    assert.equal(calls.filter((c) => c.url.endsWith('/refunds')).length, 1);
  });
});

test('money: spending is written down and removed', async () => {
  const shop = await shopIn();
  says(await shop.post('/admin/money/add', { amount: 'lots', kind: 'ads' }), 'Write money like 12');
  moved(await shop.post('/admin/money/add', { amount: '12.50', kind: 'ads', day: '2026-12-20', note: 'boost' }), '/admin/money');
  const row = one(shop, 'SELECT * FROM expenses');
  assert.equal(row.cents, 1250);
  moved(await shop.post('/admin/money/remove', { id: String(row.id) }), '/admin/money');
  assert.equal(shop.rows('SELECT * FROM expenses').length, 0);
});

test('messages: an email goes only to the buyer on the order; fit keeps her words when the helper fails', async () => {
  const shop = await shopIn({ RESEND_API_KEY: undefined });
  const id = await paidOrder(shop);
  const base = { template: 'shipped', order: String(id), subject: 'Your box', body: 'It is on the way.' };
  says(await shop.post('/admin/messages/send', { ...base, do: 'email' }), 'Email is not set up yet');
  says(await shop.post('/admin/messages/send', { ...base, do: 'fit' }), 'Your words are unchanged');
  // Her buyer's address and last name never reach the model, and come back in the answer.
  let asked = '';
  shop.env.AI = { run: async (_model, { messages }) => { asked = messages[1].content; return { response: asked.split('Message:\n')[1] }; } };
  const private_ = 'Buyer, 1 A St is in Austin 78701.';
  says(await shop.post('/admin/messages/send', { ...base, body: private_, do: 'fit' }), private_);
  for (const word of ['Buyer', '1 A St', 'Austin', '78701']) assert.ok(!asked.includes(word), `${word} reached the model`);
  await withFetch(async () => ({ body: { id: 'em_1' } }), async (calls) => {
    await saveSecret(shop.env, 'resend_key', 're_abcdefgh1');
    await saveSecret(shop.env, 'email_from', 'hello@example.com');
    says(await shop.post('/admin/messages/send', { ...base, do: 'email', to: 'stranger@example.com' }), 'Sent to buyer@example.com');
    const mail = calls.filter((c) => c.url.includes('resend'));
    assert.equal(mail.length, 1);
    assert.ok(!String(mail[0].body).includes('stranger@example.com'));
  });
});

test('friends: add, edit, mark texted, remove, and no text is ever sent for her', async () => {
  const shop = await shopIn();
  await withFetch(ok, async (calls) => {
    says(await shop.post('/admin/friends/add', { list: 'Kay 5125550101' }), 'ready');
    const row = () => one(shop, 'SELECT * FROM friends');
    const id = String(row().id);
    moved(await shop.post('/admin/friends/save', { id, message: 'hey Kay' }), '/admin/friends');
    assert.equal(row().message, 'hey Kay');
    says(await shop.post('/admin/friends/save', { id, message: '' }), 'A text cannot be empty');
    moved(await shop.post('/admin/friends/texted', { id }), '/admin/friends');
    assert.ok(row().texted_at);
    moved(await shop.post('/admin/friends/remove', { id }), '/admin/friends');
    assert.equal(row(), undefined);
    assert.equal(calls.length, 0);
  });
});

test('reviews: marking a friend labels the review and keeps it', async () => {
  const shop = await shopIn();
  const orderId = await paidOrder(shop);
  shop.env.DB.raw.prepare("INSERT INTO reviews (order_id, product_id, name, rating, body, created_at) VALUES (?, 1, 'Kay', 5, 'good', ?)").run(orderId, Date.now());
  const id = one(shop, 'SELECT id FROM reviews').id;
  moved(await shop.post('/admin/reviews/friend', { id: String(id) }), '/admin/reviews');
  assert.equal(one(shop, 'SELECT friend FROM reviews WHERE id=?', id).friend, 1);
});

// The whole database, so "nothing changed" means nothing anywhere.
const dump = (shop) => JSON.stringify(shop.rows("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('sessions','rate','sqlite_sequence') ORDER BY name").map((t) => [t.name, shop.rows(`SELECT * FROM ${t.name}`)]));

const EVERY_POST = [
  '/admin/logout', '/admin/start/mark', '/admin/settings/save', '/admin/settings/passcode',
  '/admin/connections/save', '/admin/connections/test', '/admin/connections/forget',
  '/admin/research/find', '/admin/research/pass', '/admin/research/add',
  '/admin/products/new', '/admin/products/1/save', '/admin/products/1/write', '/admin/products/1/publish', '/admin/products/1/hide', '/admin/products/1/remove',
  '/admin/orders/1/sent', '/admin/orders/1/shipped', '/admin/orders/1/delivered', '/admin/orders/1/delay', '/admin/orders/1/reply', '/admin/orders/1/refund',
  '/admin/money/add', '/admin/money/remove', '/admin/messages/send',
  '/admin/friends/add', '/admin/friends/save', '/admin/friends/texted', '/admin/friends/remove', '/admin/reviews/friend',
];

test('every admin button refuses a stranger, a stale page and another website', async () => {
  const shop = await shopIn();
  await paidOrder(shop);
  const fields = { step: 'box', done: '1', what: 'stripe', id: '1', amount: '5', kind: 'ads', list: 'Kay 5125550101', reply: 'cancel', template: 'shipped', store_name: 'X', owner_name: 'X', shipping: '1', free: '1' };
  const before = dump(shop);
  await withFetch(ok, async (calls) => {
    for (const path of EVERY_POST) {
      const stale = await shop.req(path, { form: { ...fields, csrf: 'wrong' } });
      assert.equal(stale.status, 403, `${path} took a wrong token`);
      const bare = await shop.req(path, { form: fields });
      assert.equal(bare.status, 403, `${path} took no token`);
      const away = await shop.req(path, { form: { ...fields, csrf: shop.jar.csrf }, headers: { origin: 'https://evil.example' } });
      assert.equal(away.status, 403, `${path} took another website`);
      const stranger = await shop.req(path, { form: { ...fields, csrf: shop.jar.csrf }, anon: true });
      assert.equal(stranger.location, '/admin/login', `${path} let a stranger in`);
    }
    assert.equal(calls.length, 0);
  });
  assert.equal(dump(shop), before);
  assert.equal((await shop.req('/admin/orders')).status, 200, 'she is still signed in');
});
