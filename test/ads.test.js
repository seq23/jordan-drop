// Ads are only ever made switched off, a post is never sent twice, and only hashed buyer details leave the shop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { saveSecret } from '../src/lib/security.js';
import { setSetting } from '../src/lib/core.js';
import { easternToDate, sendPurchase } from '../src/lib/ads.js';
import { makeShop, withFetch } from './harness.js';

const sha = (s) => createHash('sha256').update(s).digest('hex');

const PACK = {
  hooks: ['h1', 'h2', 'h3', 'h4', 'h5'], script: 'Say this.', captions: ['cap one', 'cap two', 'cap three'],
  headlines: ['Night box', 'two', 'three'], meta: 'Words for Meta.', tiktok: 't', pinterest: 'p', snapchat: 's', google: 'g',
};
const KEYS = {
  meta: { meta_token: 'meta-tok', meta_ad_account: '123456', meta_pixel: '999', meta_page: '777' },
  tiktok: { tiktok_token: 'tt-tok', tiktok_advertiser: '555', tiktok_pixel: 'CPIXEL' },
  postiz: { postiz_key: 'pz-key' },
};

async function connect(shop, ...ids) {
  for (const id of ids) {
    for (const [name, value] of Object.entries(KEYS[id])) await saveSecret(shop.env, name, value);
    await setSetting(shop.env, `ok_${id}`, '1');
  }
}

function addBox(shop, { price = 4200, cost = 1500 } = {}) {
  shop.env.DB.raw.prepare(`INSERT INTO products (slug, name, tagline, description, inside, who_for, price_cents, cost_cents, image, status, is_sample, in_stock, created_at)
    VALUES ('night-box', 'Night Box', 'For late nights', 'A box.', 'Mask', 'You', ?, ?, '/img/p1.jpg', 'live', 0, 1, 1)`).run(price, cost);
  shop.media.set('p1.jpg', { v: new Uint8Array([1, 2, 3]), o: { httpMetadata: { contentType: 'image/jpeg' } } });
  return shop.rows("SELECT id FROM products WHERE slug = 'night-box'")[0].id;
}

async function shopWith(...ids) {
  const shop = makeShop({ AI: { async run() { return { response: JSON.stringify(PACK) }; } } });
  await shop.signIn();
  const id = addBox(shop);
  await connect(shop, ...ids);
  return { shop, id };
}

// Meta answers every create with an id, unless the test says which one fails.
const meta = (fail = '') => async (method, url) => {
  const step = url.pathname.split('/').pop();
  if (step === fail) return { status: 400, body: { error: { message: 'Meta did not like that.' } } };
  if (step === 'adimages') return { body: { images: { bytes: { hash: 'h4sh' } } } };
  return { body: { id: `${step}-1` } };
};
const press = (shop, id, what, fields = {}) => shop.post(`/admin/ads/${id}/${what}`, fields);
const lastStep = (c) => c.url.split('/').pop();

test('Meta: campaign, ad set and ad are all made paused', async () => {
  const { shop, id } = await shopWith('meta');
  await press(shop, id, 'write');
  await withFetch(meta(), async (calls) => {
    const r = await press(shop, id, 'meta', { daily: '10', ship: '0' });
    assert.match(r.text, /Made on Meta, paused/);
    assert.deepEqual(calls.map(lastStep), ['campaigns', 'adsets', 'adimages', 'adcreatives', 'ads']);
    for (const c of calls.filter((x) => ['campaigns', 'adsets', 'ads'].includes(lastStep(x)))) assert.equal(c.params.get('status'), 'PAUSED', lastStep(c));
    assert.doesNotMatch(calls.map((c) => c.body).join('&'), /ACTIVE/);
    assert.equal(calls[1].params.get('daily_budget'), '1000');
  });
});

test('Meta: a daily amount over 50 dollars is held to 50', async () => {
  const { shop, id } = await shopWith('meta');
  await press(shop, id, 'write');
  await withFetch(meta(), async (calls) => {
    await press(shop, id, 'meta', { daily: '9000', ship: '0' });
    assert.equal(calls[1].params.get('daily_budget'), '5000');
  });
});

test('Meta: a second press inside ten minutes makes nothing', async () => {
  const { shop, id } = await shopWith('meta');
  await press(shop, id, 'write');
  await withFetch(meta(), async (calls) => {
    await press(shop, id, 'meta', { daily: '10' });
    const before = calls.length;
    const r = await press(shop, id, 'meta', { daily: '10' });
    assert.match(r.text, /You made this a few minutes ago/);
    assert.equal(calls.length, before);
  });
});

test('Meta: a stop half way says what was made and that it is paused', async () => {
  const { shop, id } = await shopWith('meta');
  await press(shop, id, 'write');
  await withFetch(meta('adsets'), async (calls) => {
    const r = await press(shop, id, 'meta', { daily: '10' });
    assert.match(r.text, /Meta stopped at the ad set/);
    assert.match(r.text, /paused in Ads Manager and spends nothing: campaign\./);
    assert.deepEqual(calls.map(lastStep), ['campaigns', 'adsets']);
  });
  assert.equal(shop.rows('SELECT note FROM ad_runs')[0].note, 'Stopped at the ad set.');
});

test('Meta: when nothing was made, she may try again at once', async () => {
  const { shop, id } = await shopWith('meta');
  await press(shop, id, 'write');
  await withFetch(meta('campaigns'), async () => {
    assert.match((await press(shop, id, 'meta', { daily: '10' })).text, /Meta stopped at the campaign/);
  });
  assert.equal(shop.rows('SELECT * FROM ad_runs').length, 0);
});

test('TikTok: the campaign is sent switched off, never on', async () => {
  const { shop, id } = await shopWith('tiktok');
  await withFetch(async () => ({ body: { code: 0, data: { campaign_id: 'c1' } } }), async (calls) => {
    const r = await press(shop, id, 'tiktok', { daily: '10' });
    assert.match(r.text, /switched off/);
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(calls[0].body).operation_status, 'DISABLE');
    assert.doesNotMatch(calls[0].body, /ENABLE/);
  });
});

test('TikTok: a no from TikTok is said, and nothing is kept', async () => {
  const { shop, id } = await shopWith('tiktok');
  await withFetch(async () => ({ body: { code: 40002, message: 'Bad advertiser.' } }), async () => {
    assert.match((await press(shop, id, 'tiktok', { daily: '10' })).text, /TikTok said no/);
  });
  assert.equal(shop.rows('SELECT * FROM ad_runs').length, 0);
});

test('nothing is made when an ad account is not connected', async () => {
  const { shop, id } = await shopWith();
  await press(shop, id, 'write');
  await withFetch(meta(), async (calls) => {
    assert.match((await press(shop, id, 'meta', { daily: '10' })).text, /Connect Meta first/);
    assert.match((await press(shop, id, 'tiktok', { daily: '10' })).text, /Connect TikTok first/);
    assert.equal(calls.length, 0);
  });
});

test('nothing is made when the box cannot make money from an ad', async () => {
  const shop = makeShop({ AI: { async run() { return { response: JSON.stringify(PACK) }; } } });
  await shop.signIn();
  const id = addBox(shop, { price: 1000, cost: 1500 });
  await connect(shop, 'meta', 'tiktok');
  await press(shop, id, 'write');
  await withFetch(meta(), async (calls) => {
    for (const what of ['meta', 'tiktok']) assert.match((await press(shop, id, what, { daily: '10' })).text, /Nothing was made/);
    assert.equal(calls.length, 0);
  });
});

test('when the writing helper fails, nothing is saved and she is told', async () => {
  const shop = makeShop();
  await shop.signIn();
  const id = addBox(shop);
  const r = await press(shop, id, 'write');
  assert.match(r.text, /The writing helper could not finish the ads\. Nothing changed/);
  assert.equal(shop.rows('SELECT * FROM ad_packs').length, 0);
});

// ---- posts ----

const postiz = (fail = '') => async (method, url) => {
  if (url.pathname.endsWith('/integrations')) return { body: [{ id: 'ig', name: 'Her IG', identifier: 'instagram' }, { id: 'yt', name: 'Her YouTube', identifier: 'youtube' }] };
  if (url.pathname.endsWith(fail || '/never')) return { status: 500, body: {} };
  if (url.pathname.endsWith('/upload')) return { body: { id: 'u1', path: 'https://uploads.example/u1.jpg' } };
  return { status: 201, body: [] };
};
const soon = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  .format(new Date(Date.now() + 86400000)).replace(' ', 'T');
const posted = (calls) => calls.filter((c) => c.method === 'POST' && c.url.endsWith('/posts'));

test('a post is planned once, to the picked place, at the picked time', async () => {
  const { shop, id } = await shopWith('postiz');
  const when = soon();
  await withFetch(postiz(), async (calls) => {
    const r = await press(shop, id, 'post', { pick: 'ig', text: 'New box', when });
    assert.match(r.text, /Planned in Postiz for Her IG/);
    const sent = JSON.parse(posted(calls)[0].body);
    assert.equal(sent.type, 'schedule');
    assert.equal(sent.date, easternToDate(when).toISOString());
    assert.deepEqual(sent.posts.map((p) => p.integration.id), ['ig']);
    const again = await press(shop, id, 'post', { pick: 'ig', text: 'New box', when });
    assert.match(again.text, /You planned this same post a few minutes ago/);
    assert.equal(posted(calls).length, 1);
  });
});

test('a post in the past, or to a place Postiz does not have, is not sent', async () => {
  const { shop, id } = await shopWith('postiz');
  await withFetch(postiz(), async (calls) => {
    assert.match((await press(shop, id, 'post', { pick: 'ig', text: 'Old', when: '2020-01-01T10:00' })).text, /at least 5 minutes from now/);
    assert.match((await press(shop, id, 'post', { pick: 'yt', text: 'No', when: soon() })).text, /Pick at least one place/);
    assert.equal(posted(calls).length, 0);
  });
});

test('when Postiz does not take the photo, nothing is planned and she can try again', async () => {
  const { shop, id } = await shopWith('postiz');
  const fields = { pick: 'ig', text: 'New box', when: soon() };
  await withFetch(postiz('/upload'), async (calls) => {
    assert.match((await press(shop, id, 'post', fields)).text, /Postiz did not take the photo\. Nothing was planned/);
    assert.equal(posted(calls).length, 0);
  });
  await withFetch(postiz(), async () => {
    assert.match((await press(shop, id, 'post', fields)).text, /Planned in Postiz/);
  });
});

test('a time typed as New York time keeps to the clock on both sides of a clock change', () => {
  assert.equal(easternToDate('2026-12-25T19:00').toISOString(), '2026-12-26T00:00:00.000Z');
  assert.equal(easternToDate('2027-07-01T19:00').toISOString(), '2027-07-01T23:00:00.000Z');
  assert.equal(easternToDate('2027-03-14T03:30').toISOString(), '2027-03-14T07:30:00.000Z');
  assert.equal(easternToDate('2027-11-07T03:00').toISOString(), '2027-11-07T08:00:00.000Z');
  assert.equal(easternToDate('not a time'), null);
});

// ---- what leaves the shop about a buyer ----

const order = (over = {}) => ({ id: 7, test: 0, buyer_ua: 'Phone', email: ' Buyer@Example.com ', phone: '(312) 555-0188', total_cents: 4200, paid_at: Date.now(), ...over });
const accepts = async () => ({ body: { code: 0 } });

test('a sale is told with hashed contact details only', async () => {
  const { shop } = await shopWith('meta', 'tiktok');
  await withFetch(accepts, async (calls) => {
    assert.deepEqual((await sendPurchase(shop.env, order(), 'https://shop.test')).sent, ['meta', 'tiktok']);
    const all = calls.map((c) => decodeURIComponent(String(c.body))).join(' ');
    assert.doesNotMatch(all, /buyer@example|555-?0188/i);
    assert.ok(all.includes(sha('buyer@example.com')));
    assert.ok(all.includes(sha('13125550188')));
  });
});

test('practice orders and buyers who asked not to be shared are never told', async () => {
  const { shop } = await shopWith('meta', 'tiktok');
  await withFetch(accepts, async (calls) => {
    await sendPurchase(shop.env, order({ test: 1 }), 'https://shop.test');
    await sendPurchase(shop.env, order({ buyer_ua: '' }), 'https://shop.test');
    assert.equal(calls.length, 0);
  });
});

// The real path: an ad link, the shop, check out, paid, then the sale is counted for that ad.
async function buyFromAd({ gpc = false } = {}) {
  const shop = makeShop({ STRIPE_SECRET_KEY: 'sk_live_not_a_real_key' });
  const id = addBox(shop);
  await connect(shop, 'meta');
  const headers = { 'user-agent': 'Phone', ...(gpc && { 'sec-gpc': '1' }) };
  const landed = await shop.req('/p/night-box?utm_source=meta&utm_campaign=night-box&utm_content=a', { anon: true, headers });
  const ad = (landed.headers.get('set-cookie') || '').split(';')[0];
  const sent = [];
  await withFetch(async (method, url) => {
    if (url.hostname === 'graph.facebook.com') { sent.push(url.pathname); return { body: {} }; }
    if (url.pathname === '/v1/checkout/sessions') return { body: { id: 'cs_live_1', url: 'https://checkout.stripe.test/pay' } };
    const total = shop.rows('SELECT total_cents FROM orders')[0].total_cents;
    return { body: { id: 'cs_live_1', payment_status: 'paid', amount_total: total, currency: 'usd', payment_intent: 'pi_1', customer_details: { email: 'buyer@example.com' } } };
  }, async () => {
    await shop.req('/checkout', { form: {}, anon: true, headers: { ...headers, cookie: `bag=${id}:1; ${ad}` } });
    await shop.req('/thanks?session_id=cs_live_1', { anon: true, headers });
  });
  return { shop, landed, order: shop.rows('SELECT * FROM orders')[0], sent };
}

test('a buyer from an ad is counted for that ad, and the sale is told once', async () => {
  const { landed, order: o, sent } = await buyFromAd();
  assert.match(landed.text, /src="\/pixel\.js" data-pixel="999"/);
  assert.ok(o.paid_at);
  assert.equal(o.ad_src, 'meta');
  assert.equal(o.ad_name, 'night-box.a');
  assert.deepEqual(sent, ['/v27.0/999/events']);
});

test('a browser that says do not share gets no pixel and nothing is sent', async () => {
  const { landed, order: o, sent } = await buyFromAd({ gpc: true });
  assert.doesNotMatch(landed.text, /pixel\.js/);
  assert.ok(o.paid_at);
  assert.deepEqual(sent, []);
});

test('the pixel is only on shop pages, never on a page whose address holds an order or payment', async () => {
  const { shop, order: o } = await buyFromAd();
  for (const path of [`/thanks?session_id=cs_live_1`, `/order/${o.id}?t=${o.token}`, `/review/${o.token}`, '/admin/setup']) {
    const r = await shop.req(path, { anon: true });
    assert.doesNotMatch(r.text, /pixel\.js/, path);
  }
  assert.match((await shop.req('/', { anon: true })).text, /pixel\.js/);
});
