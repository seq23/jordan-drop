// Set up: an account says "Connected" only after its own company answered yes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShop, withFetch } from './harness.js';
import { STEPS, step, saveStep, testStep, accounts } from '../src/lib/providers.js';
import { readSecret } from '../src/lib/security.js';

const ctx = { origin: 'https://shop.example', settings: { contact_email: 'me@example.com' } };
const typed = {
  stripe: { stripe_secret: 'sk_test_abcdefgh1' },
  claude: { claude_key: 'sk-ant-abcdefgh1' },
  resend: { resend_key: 're_abcdefgh1' },
  domain: { email_from: 'hello@example.com' },
  cj: { cj_key: 'cj-key-abcdefgh' },
  meta: { meta_token: 'm'.repeat(30), meta_ad_account: 'act_123456', meta_pixel: '654321', meta_page: '777777' },
  tiktok: { tiktok_token: 't'.repeat(30), tiktok_advertiser: '123456', tiktok_pixel: 'ABCDEFGHIJ12' },
  postiz: { postiz_key: 'p'.repeat(20) },
  shopify: { shopify_shop: 'night-shop.myshopify.com', shopify_client_id: 'a'.repeat(32), shopify_secret: 'shpss_' + 'b'.repeat(30) },
  whop: { whop_key: 'w'.repeat(20) },
};
// What each company sends back when the key is good.
const good = {
  stripe: async (method, url) => {
    if (url.pathname === '/v1/balance') return { body: { livemode: false } };
    if (method === 'POST') return { body: { id: 'we_1', secret: 'whsec_madeForTest1' } };
    return { body: { data: [] } };
  },
  claude: async () => ({ body: { content: [{ type: 'text', text: 'ready' }] } }),
  resend: async () => ({ body: { id: 'em_1' } }),
  domain: async () => ({ body: { id: 'em_2' } }),
  cj: async () => ({ body: { result: true, data: { accessToken: 'x' } } }),
  meta: async () => ({ body: { id: '123' } }),
  tiktok: async () => ({ body: { code: 0, data: { list: [{ advertiser_id: '123456' }] } } }),
  postiz: async () => ({ body: [] }),
  // Shopify: a day pass, then the list of what her app may do.
  shopify: async (_method, url) => (url.pathname.endsWith('/access_token') ? { body: { access_token: 'x' } }
    : { body: { data: { currentAppInstallation: { accessScopes: ['write_products', 'write_publications', 'read_orders', 'write_merchant_managed_fulfillment_orders'].map((handle) => ({ handle })) } } } }),
  whop: async () => ({ body: { id: 'biz_1' } }),
};

const fresh = async (id) => {
  const shop = makeShop({ STRIPE_SECRET_KEY: undefined, STRIPE_WEBHOOK_SECRET: undefined });
  await shop.signIn();
  // The web address step needs the email account first.
  if (id === 'domain') await withFetch(good.resend, () => saveStep(shop.env, step('resend'), typed.resend, ctx));
  return shop;
};
const done = async (env, id) => (await accounts(env)).find((a) => a.id === id).done;

test('every account on the list has a test case here', () => {
  assert.deepEqual(STEPS.map((s) => s.id), Object.keys(typed));
});

for (const id of Object.keys(typed)) {
  test(`${id}: a good answer connects it, and a later bad or odd answer takes that away`, async () => {
    const shop = await fresh(id);
    assert.equal(await done(shop.env, id), false);
    await withFetch(good[id], async () => {
      const saved = await saveStep(shop.env, step(id), typed[id], ctx);
      assert.equal(saved.ok, true, saved.say);
    });
    assert.equal(await done(shop.env, id), true);
    for (const answer of [{ status: 401, body: {} }, { status: 500, body: {} }, { body: {} }]) {
      await withFetch(good[id], () => testStep(shop.env, step(id), ctx));
      await withFetch(async () => answer, async () => {
        const res = await testStep(shop.env, step(id), ctx);
        assert.equal(res.ok, false, `${JSON.stringify(answer)} was believed: ${res.say}`);
      });
      assert.equal(await done(shop.env, id), false);
    }
  });
}

test('stripe: a key Stripe refuses is not kept', async () => {
  const shop = await fresh('stripe');
  await withFetch(async () => ({ status: 401, body: {} }), async () => {
    const res = await saveStep(shop.env, step('stripe'), typed.stripe, ctx);
    assert.equal(res.ok, false);
  });
  assert.equal(await readSecret(shop.env, 'stripe_secret'), '');
});

test('stripe: a good key without the order link is not "Connected"', async () => {
  const shop = await fresh('stripe');
  await withFetch(async (method, url) => (url.pathname === '/v1/balance' ? { body: { livemode: false } } : { status: 403, body: {} }), async () => {
    const res = await saveStep(shop.env, step('stripe'), typed.stripe, ctx);
    assert.equal(res.ok, false);
    assert.match(res.say, /by hand/);
  });
  assert.equal(await done(shop.env, 'stripe'), false);
});

test('a box in the wrong shape is refused before any company is called', async () => {
  const shop = await fresh('cj');
  await withFetch(good.stripe, async (calls) => {
    const res = await saveStep(shop.env, step('stripe'), { stripe_secret: 'pk_test_abcdefgh1' }, ctx);
    assert.match(res.say, /public key/);
    const meta = await saveStep(shop.env, step('meta'), { ...typed.meta, meta_pixel: 'abc' }, ctx);
    assert.equal(meta.ok, false);
    assert.equal(calls.length, 0);
  });
  assert.equal(await readSecret(shop.env, 'meta_token'), '');
});

test('Set up shows every account with its steps, links, cost and a box; no secret comes back', async () => {
  const shop = await fresh('cj');
  await withFetch(good.cj, () => saveStep(shop.env, step('cj'), typed.cj, ctx));
  const res = await shop.req('/admin/start?open=stripe');
  assert.equal(res.status, 200);
  for (const s of STEPS) {
    assert.ok(res.text.includes(`id="${s.id}"`), `${s.id} has no card`);
    for (const [href] of s.links) assert.ok(res.text.includes(`href="${href.replaceAll('&', '&amp;')}"`), `${s.id} is missing ${href}`);
    for (const f of s.fields) assert.ok(res.text.includes(`name="${f.name}"`), `${s.id} has no box ${f.name}`);
  }
  assert.ok(res.text.includes('1 of 10</b> connected'));
  assert.ok(res.text.includes('Saved. Ends in …efgh.'));
  assert.ok(!res.text.includes(typed.cj.cj_key), 'a saved key was printed');
  assert.match(res.text, /id="stripe"[^>]* open/);
});

test('Home asks for the needed accounts until they are connected, never the extra ones', async () => {
  const shop = await fresh('stripe');
  const before = (await shop.req('/admin')).text;
  assert.ok(before.includes('0 of 10 accounts connected'));
  assert.ok(before.includes('href="/admin/start?open=stripe#stripe"'));
  assert.ok(!before.includes('?open=claude'));
  await withFetch(good.stripe, () => saveStep(shop.env, step('stripe'), typed.stripe, ctx));
  await withFetch(good.resend, () => saveStep(shop.env, step('resend'), typed.resend, ctx));
  const after = (await shop.req('/admin')).text;
  assert.ok(after.includes('2 of 10 accounts connected'));
  assert.ok(!after.includes('?open='), 'a connected account is still on her list');
});
