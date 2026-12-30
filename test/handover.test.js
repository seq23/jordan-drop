// Handover: what the builder's trial leaves behind is removed, real orders stop the run, and nothing
// is called done when it was not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShop } from './harness.js';
import { handover, readArgs, wrangler } from '../scripts/handover.mjs';
import { saveSecret, makeLink } from '../src/lib/security.js';

const HELD = ['reviews', 'outbox', 'orders', 'secrets', 'sessions', 'rate_limits', 'links', 'ad_runs', 'ad_packs'];
const queryOn = (shop) => async (sql) => shop.env.DB.raw.prepare(sql).all().map((r) => ({ ...r }));
const counts = (shop, tables) => Object.fromEntries(tables.map((t) => [t, shop.rows(`SELECT COUNT(*) AS n FROM ${t}`)[0].n]));

function worker(names, { stuck = false } = {}) {
  const have = new Set(names);
  const puts = [];
  return {
    have, puts,
    async list() { return [...have]; },
    async remove(name) { if (!stuck) have.delete(name); },
    async put(name, value) { puts.push([name, value]); },
  };
}

// A shop the builder has tried: signed in, keys saved, a practice sale with its mail and review.
async function triedShop() {
  const shop = makeShop();
  await shop.req('/', { anon: true }); // the first visit puts the sample kits on the shelf
  await shop.signIn();
  await saveSecret(shop.env, 'stripe_secret', 'sk_test_builder0000');
  await saveSecret(shop.env, 'resend_key', 're_builder0000');
  await makeLink(shop.env, 'reset');
  const run = (sql) => shop.env.DB.raw.exec(sql);
  run(`INSERT INTO orders (token, status, items, subtotal_cents, shipping_cents, total_cents, test, created_at, updated_at)
    VALUES ('t1', 'new', '[]', 100, 0, 100, 1, 1, 1)`);
  run("INSERT INTO reviews (order_id, product_id, rating, body, name, test, created_at) VALUES (1, 1, 5, 'ok', 'Builder', 1, 1)");
  run("INSERT INTO outbox (order_id, kind, to_email, subject, body, created_at) VALUES (1, 'order', 'a@example.com', 's', 'b', 1)");
  run("INSERT INTO outbox (order_id, kind, to_email, subject, body, created_at) VALUES (NULL, 'reset', 'a@example.com', 's', 'b', 1)");
  run("INSERT INTO rate_limits (k, window_start, n) VALUES ('x', 1, 1)");
  run("INSERT INTO ad_packs (product_id, data, created_at) VALUES (1, '{}', 1)");
  run("INSERT INTO ad_runs (product_id, platform, created_at) VALUES (1, 'meta', 1)");
  run("INSERT INTO friends (name, phone, message, created_at) VALUES ('F', '+15555550100', 'hi', 1)");
  run("INSERT INTO drop_list (phone, name, consent_text, created_at) VALUES ('+15555550101', 'D', 'yes', 1)");
  run("INSERT INTO expenses (day, kind, cents) VALUES ('2026-12-01', 'ads', 100)");
  run(`INSERT OR REPLACE INTO settings (k, v) VALUES ('stripe_webhook_id', 'we_builder'), ('whop_club', '{}'), ('ok_resend', '1'),
    ('contact_email', 'builder@example.com'), ('okay_to_keep', '1')`);
  run("UPDATE products SET shopify_id = 'gid1', whop_url = 'https://whop.test/x' WHERE id = (SELECT MIN(id) FROM products)");
  return shop;
}

const MINE = ['--my-sign-in', 'owner@example.com'];

const go = async (shop, argv, extra = {}) => {
  const said = [];
  const code = await handover(readArgs(argv), { query: queryOn(shop), secrets: worker([]), out: (l) => said.push(l), ...extra });
  return { code, said: said.join('\n') };
};

test('without --wipe it says what is there and removes nothing', async () => {
  const shop = await triedShop();
  const before = counts(shop, [...HELD, 'settings', 'friends']);
  const secrets = worker(['STRIPE_SECRET_KEY']);
  const r = await go(shop, ['--remote'], { secrets });
  assert.equal(r.code, 0);
  assert.deepEqual(counts(shop, [...HELD, 'settings', 'friends']), before);
  assert.deepEqual([...secrets.have], ['STRIPE_SECRET_KEY']);
  assert.deepEqual(secrets.puts, []);
  assert.ok(r.said.includes('STRIPE_SECRET_KEY'));
});

test('--wipe takes out everything the builder left, keeps the products and signs the builder out', async () => {
  const shop = await triedShop();
  const products = counts(shop, ['products']).products;
  assert.ok(products > 0);
  const r = await go(shop, ['--wipe']);
  assert.equal(r.code, 0);
  assert.deepEqual(counts(shop, HELD), Object.fromEntries(HELD.map((t) => [t, 0])));
  const keys = shop.rows('SELECT k FROM settings').map((s) => s.k);
  for (const k of ['passcode_hash', 'owner_email', 'stripe_webhook_id', 'whop_club', 'ok_resend']) assert.equal(keys.includes(k), false, k);
  for (const k of ['seeded', 'contact_email', 'okay_to_keep']) assert.equal(keys.includes(k), true, k);
  assert.equal(counts(shop, ['products']).products, products);
  assert.deepEqual(shop.rows("SELECT id FROM products WHERE shopify_id IS NOT NULL OR whop_url <> ''"), []);
  assert.deepEqual(counts(shop, ['friends', 'drop_list', 'expenses']), { friends: 1, drop_list: 1, expenses: 1 });
  assert.equal((await shop.req('/admin/orders')).status === 200, false, 'the old sign-in still opens the admin');
});

test('--also removes the lists that were named, and only those', async () => {
  const shop = await triedShop();
  assert.equal((await go(shop, ['--wipe', '--also', 'friends,details'])).code, 0);
  assert.deepEqual(counts(shop, ['friends', 'drop_list', 'expenses']), { friends: 0, drop_list: 1, expenses: 1 });
  assert.equal(shop.rows("SELECT k FROM settings WHERE k = 'contact_email'").length, 0);
  assert.equal((await go(shop, ['--wipe', '--also', 'drop-list,expenses'])).code, 0);
  assert.deepEqual(counts(shop, ['drop_list', 'expenses']), { drop_list: 0, expenses: 0 });
});

test('one real order stops it: nothing is removed anywhere', async () => {
  const shop = await triedShop();
  shop.env.DB.raw.exec(`INSERT INTO orders (token, status, items, subtotal_cents, shipping_cents, total_cents, test, created_at, updated_at)
    VALUES ('real', 'new', '[]', 100, 0, 100, 0, 1, 1)`);
  const before = counts(shop, [...HELD, 'settings', 'friends']);
  const secrets = worker(['STRIPE_SECRET_KEY']);
  const r = await go(shop, ['--remote', '--wipe', '--also', 'friends'], { secrets });
  assert.equal(r.code, 2);
  assert.deepEqual(counts(shop, [...HELD, 'settings', 'friends']), before);
  assert.deepEqual([...secrets.have], ['STRIPE_SECRET_KEY']);
  assert.deepEqual(secrets.puts, []);
});

test('issuing a setup link blocks a later wipe before there are real orders', async () => {
  const shop = makeShop();
  const secrets = worker(['STRIPE_SECRET_KEY']);
  assert.equal((await go(shop, ['--remote', '--link', '--url', 'https://shop.test'], { secrets })).code, 0);
  const links = counts(shop, ['links']);
  assert.equal((await go(shop, ['--remote', '--wipe'], { secrets })).code, 2);
  assert.deepEqual(counts(shop, ['links']), links);
  assert.deepEqual([...secrets.have], ['STRIPE_SECRET_KEY']);
  assert.deepEqual(secrets.puts, []);
});

test('a link made on the local copy never locks that copy against a wipe', async () => {
  const shop = await triedShop();
  const secrets = worker(['STRIPE_SECRET_KEY']);
  assert.equal((await go(shop, ['--link', '--url', 'https://shop.test'], { secrets })).code, 0);
  assert.equal((await go(shop, ['--wipe'], { secrets })).code, 0);
  assert.equal(counts(shop, ['links']).links, 0);
  // A copy already marked by the earlier script is not stuck either.
  shop.env.DB.raw.exec("INSERT OR IGNORE INTO settings (k, v) VALUES ('handover_link_issued', '1')");
  assert.equal((await go(shop, ['--wipe'], { secrets })).code, 0);
});

test('a legacy remote owner with no real orders is protected before any write', async () => {
  const shop = await triedShop();
  const read = queryOn(shop);
  const query = (sql) => {
    assert.match(sql, /^SELECT/);
    return read(sql);
  };
  const secrets = worker(['STRIPE_SECRET_KEY']);
  assert.equal((await go(shop, ['--remote', '--wipe'], { query, secrets })).code, 2);
  assert.deepEqual([...secrets.have], ['STRIPE_SECRET_KEY']);
  assert.deepEqual(secrets.puts, []);
});

test('a shop the builder signed in to is wiped only when that sign-in is named', async () => {
  const shop = await triedShop();
  const secrets = worker(['STRIPE_SECRET_KEY']);
  for (const other of [[], ['--my-sign-in', 'someone@else.test'], ['--my-sign-in']]) {
    const r = await go(shop, ['--remote', '--wipe', ...other], { secrets });
    assert.equal(r.code, 2, other.join(' '));
    assert.equal(r.said.includes('owner@example.com'), false, 'the saved email is printed');
  }
  assert.deepEqual([...secrets.have], ['STRIPE_SECRET_KEY']);
  await assert.rejects(go(shop, ['--remote', '--wipe', ...MINE], {
    query: async (sql) => (sql.startsWith('SELECT v ') ? undefined : queryOn(shop)(sql)), secrets,
  }), /did not answer/);
  assert.equal((await go(shop, ['--remote', '--wipe', '--my-sign-in', ' Owner@Example.com '], { secrets })).code, 0);
  assert.deepEqual([...secrets.have], []);
});

test('naming your sign-in does not get past a link that was made for the owner', async () => {
  const shop = await triedShop();
  await makeLink(shop.env, 'setup');
  const secrets = worker(['STRIPE_SECRET_KEY']);
  assert.equal((await go(shop, ['--remote', '--wipe', ...MINE], { secrets })).code, 2);
  shop.env.DB.raw.exec("DELETE FROM links");
  shop.env.DB.raw.exec("INSERT INTO settings (k, v) VALUES ('handover_link_issued', '1')");
  assert.equal((await go(shop, ['--remote', '--wipe', ...MINE], { secrets })).code, 2);
  assert.deepEqual([...secrets.have], ['STRIPE_SECRET_KEY']);
});

test('a database that does not answer, or keeps the rows, is never reported as done', async () => {
  const shop = await triedShop();
  await assert.rejects(go(shop, ['--wipe'], { query: async () => { throw new Error('offline'); } }), /offline/);
  await assert.rejects(go(shop, ['--wipe'], { query: async () => [] }), /did not answer/);
  const read = queryOn(shop);
  const deaf = async (sql) => (sql.startsWith('SELECT') ? read(sql) : []);
  const secrets = worker(['STRIPE_SECRET_KEY']);
  const r = await go(shop, ['--remote', '--wipe', ...MINE], { query: deaf, secrets });
  assert.equal(r.code, 1);
  assert.deepEqual(secrets.puts, []);
});

test('on the live shop it deletes the Stripe secrets and sets a new encryption key', async () => {
  const shop = await triedShop();
  const secrets = worker(['ENCRYPTION_KEY', 'HEALTH_KEY', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET']);
  const r = await go(shop, ['--remote', '--wipe', ...MINE], { secrets });
  assert.equal(r.code, 0);
  assert.deepEqual([...secrets.have], ['ENCRYPTION_KEY', 'HEALTH_KEY']);
  assert.equal(secrets.puts.length, 1);
  assert.equal(secrets.puts[0][0], 'ENCRYPTION_KEY');
  assert.match(secrets.puts[0][1], /^[0-9a-f]{64}$/);
  assert.equal(r.said.includes(secrets.puts[0][1]), false, 'the new key is printed');
});

test('a Stripe secret that will not delete means not finished', async () => {
  const shop = await triedShop();
  const secrets = worker(['STRIPE_SECRET_KEY'], { stuck: true });
  const r = await go(shop, ['--remote', '--wipe', ...MINE], { secrets });
  assert.equal(r.code, 1);
  assert.deepEqual(secrets.puts, []);
});

test('the local copy never touches the Worker secrets', async () => {
  const shop = await triedShop();
  const secrets = worker(['STRIPE_SECRET_KEY']);
  assert.equal((await go(shop, ['--wipe'], { secrets })).code, 0);
  assert.deepEqual([...secrets.have], ['STRIPE_SECRET_KEY']);
  assert.deepEqual(secrets.puts, []);
});

test('--link gives a setup link the owner can use, and a reset link once there is a passcode', async () => {
  const shop = await triedShop();
  const first = await go(shop, ['--wipe', '--link', '--url', 'https://shop.test/']);
  const key = first.said.match(/https:\/\/shop\.test\/admin\/setup\?key=([0-9a-f]{64})$/m)?.[1];
  assert.ok(key, first.said);
  assert.equal(JSON.stringify(shop.rows('SELECT * FROM links')).includes(key), false, 'the link itself is stored');
  const made = await shop.req('/admin/setup', { anon: true, form: { key, email: 'new@example.com', passcode: 'glow-4567', again: 'glow-4567' } });
  assert.ok((made.headers.get('set-cookie') || '').includes('='), made.text.slice(0, 300));
  const second = await go(shop, ['--link', '--url', 'https://shop.test']);
  assert.match(second.said, /https:\/\/shop\.test\/admin\/reset\?key=[0-9a-f]{64}/);
  const lives = shop.rows('SELECT kind, expires_at - ? AS ms FROM links ORDER BY expires_at DESC', Date.now());
  assert.ok(lives.every((l) => (l.kind === 'reset' ? l.ms <= 3600000 : l.ms > 50 * 365 * 86400000)));
});

test('an option it does not know, or a link with no address, is refused', () => {
  for (const argv of [['--wpie'], ['--also', 'orders'], ['--link'], ['--link', '--url', 'http://shop.test'], ['--link', '--url', 'https://shop.test/admin x']]) {
    assert.throws(() => readArgs(argv), Error, argv.join(' '));
  }
  assert.equal(readArgs([]).remote, false);
  assert.equal(readArgs([]).wipe, false);
});

test('the real commands name the right database, keep the key off the command line and fail loudly', async () => {
  const ran = [];
  const answer = (body) => (args, input) => { ran.push({ args, input }); return body; };
  assert.deepEqual(await wrangler(false, answer('[{"success":true,"results":[{"n":1}]}]')).query('SELECT 1'), [{ n: 1 }]);
  assert.deepEqual(ran[0].args.slice(0, 4), ['d1', 'execute', 'jordan-drop', '--local']);
  await wrangler(true, answer('[{"success":true,"results":[]}]')).query('SELECT 1');
  assert.ok(ran[1].args.includes('--remote') && !ran[1].args.includes('--local'));
  await assert.rejects(wrangler(true, answer('[{"success":false}]')).query('SELECT 1'));
  await assert.rejects(wrangler(true, answer('not json')).query('SELECT 1'));
  await wrangler(true, answer('')).secrets.put('ENCRYPTION_KEY', 'abc123');
  assert.equal(ran.at(-1).args.includes('abc123'), false);
  assert.equal(ran.at(-1).input, 'abc123');
});
