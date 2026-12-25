// Ads and posts. Two rules hold everywhere in this file:
//  1. Nothing is ever turned on. Meta things are made PAUSED, TikTok things DISABLE.
//  2. A buyer's email and phone leave the shop only as SHA-256, and never for a practice order.
import { ask, getSetting, all, one, run, now, clip } from './core.js';
import { readSecret, sha256 } from './security.js';
import { ai } from './ai.js';
import { cardFee, usd } from './money.js';

export const META = 'https://graph.facebook.com/v27.0';
export const TIKTOK = 'https://business-api.tiktok.com/open_api/v1.3';
export const POSTIZ = 'https://api.postiz.com/public/v1';

export const PLACES = [
  ['meta', 'Meta (Instagram and Facebook)'], ['tiktok', 'TikTok'], ['pinterest', 'Pinterest'],
  ['snapchat', 'Snapchat'], ['google', 'Google'], ['instagram', 'Instagram post'],
];

export const MANAGERS = [
  ['Meta Ads Manager', 'https://adsmanager.facebook.com', 'Ads on Instagram and Facebook. Start here for a box like yours.'],
  ['TikTok Ads Manager', 'https://ads.tiktok.com', 'Short videos. Best when you have a real unboxing clip.'],
  ['Pinterest Ads', 'https://ads.pinterest.com', 'People saving gift ideas. Good before holidays and birthdays.'],
  ['Snapchat Ads', 'https://ads.snapchat.com', 'Younger buyers. Try it after Instagram or TikTok works.'],
  ['Google Ads', 'https://ads.google.com', 'People already searching for a beauty box.'],
  ['Amazon Ads', 'https://advertising.amazon.com', 'Only if you also sell the box on Amazon.'],
];

// ---- tagged links: which ad a buyer came from ----

export const cleanTag = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

export function utmLink(origin, path, { source, campaign, content }) {
  const url = new URL(path, origin);
  url.searchParams.set('utm_source', cleanTag(source));
  url.searchParams.set('utm_medium', 'paid');
  url.searchParams.set('utm_campaign', cleanTag(campaign));
  if (cleanTag(content)) url.searchParams.set('utm_content', cleanTag(content));
  return url.toString();
}

// The cookie value for a visit that came from a tagged link, or ''.
export function adTag(url) {
  const src = cleanTag(url.searchParams.get('utm_source'));
  if (!src) return '';
  const name = [url.searchParams.get('utm_campaign'), url.searchParams.get('utm_content')].map(cleanTag).filter(Boolean).join('.');
  return `${src}~${name}`;
}

export function readTag(value) {
  const [src, name] = String(value || '').split('~');
  return { src: cleanTag(src), name: String(name || '').split('.').map(cleanTag).filter(Boolean).join('.') };
}

export async function tagOrder(env, orderId, { tag, userAgent }) {
  const { src, name } = readTag(tag);
  await run(env, 'UPDATE orders SET ad_src = ?1, ad_name = ?2, buyer_ua = ?3 WHERE id = ?4', src, name, clip(userAgent || '', 300), orderId);
}

// ---- the test plan ----

// The most she can pay in ads for one sale and still not lose money.
export function breakeven(product, shipCents) {
  const price = Number(product.price_cents) || 0;
  return price - (Number(product.cost_cents) || 0) - (Number(shipCents) || 0) - cardFee(price);
}

export const TEST_CENTS = 5000;

export function testPlan(evenCents, dailyCents) {
  if (evenCents <= 0) return null;
  const daily = Math.min(Math.max(Math.round(dailyCents) || 1000, 100), TEST_CENTS);
  const stopAt = Math.min(evenCents * 2, TEST_CENTS);
  return {
    total: TEST_CENTS,
    daily,
    days: Math.ceil(TEST_CENTS / daily),
    rules: [
      `Stop an ad if it has spent ${usd(stopAt)} and made no sale.`,
      `Stop or change it if each sale costs more than ${usd(evenCents)} in ads. You lose money past that.`,
      `Keep it if each sale costs less than ${usd(evenCents)} in ads.`,
      'After 3 sales under that number, you can raise the daily limit a little, about 1 fifth.',
      `Stop the whole test at ${usd(TEST_CENTS)} and look at the numbers.`,
    ],
  };
}

// ---- the words ----

const list = (n) => ({ type: 'array', items: { type: 'string' }, minItems: n, maxItems: n });
const PACK_SCHEMA = {
  type: 'object',
  properties: {
    hooks: list(5), script: { type: 'string' }, captions: list(3), headlines: list(3),
    meta: { type: 'string' }, tiktok: { type: 'string' }, pinterest: { type: 'string' }, snapchat: { type: 'string' }, google: { type: 'string' },
  },
  required: ['hooks', 'script', 'captions', 'headlines', 'meta', 'tiktok', 'pinterest', 'snapchat', 'google'],
};

const PACK_SYSTEM = [
  'You write honest ads for a small beauty box shop run by one young woman. Buyers are Gen Z.',
  'Use only the facts given. Never invent a number, a result, a review, a discount, a deadline or a low stock warning.',
  'Never say a product cures, treats, heals or changes skin, hair or health.',
  'Short everyday words. No emojis in headlines.',
  'hooks: 5 first lines for a short video. script: a 15 to 30 second video one person can film on a phone, with what to show and what to say.',
  'captions: 3. headlines: 3, under 40 letters each. meta, tiktok, pinterest, snapchat, google: the main ad text for each, google under 90 letters.',
].join(' ');

const said = (v) => (typeof v === 'string' ? v.trim().slice(0, 1200) : '');

// The model's answer, or null when anything is missing.
export function readPack(data) {
  if (!data || typeof data !== 'object') return null;
  const many = (v, n) => (Array.isArray(v) ? v.map(said).filter(Boolean).slice(0, n) : []);
  const pack = { hooks: many(data.hooks, 5), script: said(data.script), captions: many(data.captions, 3), headlines: many(data.headlines, 3) };
  for (const k of ['meta', 'tiktok', 'pinterest', 'snapchat', 'google']) pack[k] = said(data[k]);
  const whole = pack.hooks.length === 5 && pack.captions.length === 3 && pack.headlines.length === 3
    && Object.values(pack).every((v) => v.length);
  return whole ? pack : null;
}

export const disclosure = (store) => `#ad ${store} paid me or sent me this box free.`;

export async function writePack(env, product) {
  const facts = [
    `Name: ${product.name}`, `Price: ${usd(product.price_cents)}`, `Line: ${product.tagline}`, `About: ${product.description}`,
    `What is inside: ${product.inside}`, `Who it is for: ${product.who_for}`,
  ].join('\n');
  const r = await ai(env, { system: PACK_SYSTEM, prompt: facts, maxTokens: 1800, schema: PACK_SCHEMA });
  const pack = r.ok ? readPack(r.data) : null;
  if (!pack) return { ok: false, say: 'The writing helper could not finish the ads. Nothing changed. Try again in a few minutes.' };
  await run(env, `INSERT INTO ad_packs (product_id, data, created_at) VALUES (?1, ?2, ?3)
    ON CONFLICT(product_id) DO UPDATE SET data = ?2, created_at = ?3`, product.id, JSON.stringify(pack), now());
  return { ok: true, pack };
}

export async function savedPack(env, productId) {
  const row = await one(env, 'SELECT data FROM ad_packs WHERE product_id = ?1', productId);
  try { return row ? readPack(JSON.parse(row.data)) : null; } catch { return null; }
}

// ---- making ads on Meta and TikTok ----

// Saved keys for a connected account, or null. A key we cannot read is "not connected".
async function connected(env, id, names) {
  if ((await getSetting(env, `ok_${id}`)) !== '1') return null;
  try {
    const out = {};
    for (const n of names) {
      out[n] = await readSecret(env, n);
      if (!out[n]) return null;
    }
    return out;
  } catch {
    return null;
  }
}

export const metaKeys = (env) => connected(env, 'meta', ['meta_token', 'meta_ad_account', 'meta_pixel', 'meta_page']);
export const metaPixel = (env) => connected(env, 'meta', ['meta_token', 'meta_pixel']);
export const tiktokKeys = (env) => connected(env, 'tiktok', ['tiktok_token', 'tiktok_advertiser', 'tiktok_pixel']);
export const postizKeys = (env) => connected(env, 'postiz', ['postiz_key']);

// One press makes one campaign. A second press inside ten minutes is refused, even if both arrive together.
async function claim(env, productId, platform, capCents) {
  const r = await run(env, `INSERT INTO ad_runs (product_id, platform, ids, cap_cents, note, created_at) VALUES (?1, ?2, '{}', ?3, '', ?4)
    ON CONFLICT(product_id, platform) DO UPDATE SET ids = '{}', cap_cents = ?3, note = '', created_at = ?4 WHERE ad_runs.created_at < ?5`,
  productId, platform, capCents, now(), now() - 10 * 60000);
  return r.changes === 1;
}
const release = (env, productId, platform) => run(env, 'DELETE FROM ad_runs WHERE product_id = ?1 AND platform = ?2', productId, platform);
const remember = (env, productId, platform, ids, note) => run(env, 'UPDATE ad_runs SET ids = ?3, note = ?4 WHERE product_id = ?1 AND platform = ?2', productId, platform, JSON.stringify(ids), note);

const TWICE = 'You made this a few minutes ago. Look in the ads page before you make it again.';

async function picture(env, key) {
  const file = key ? await env.MEDIA.get(key) : null;
  if (!file) return '';
  const bytes = new Uint8Array(await new Response(file.body).arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

const form = (fields) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(Object.entries(fields).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])).toString(),
});

const metaWhy = (r) => clip(r.data?.error?.error_user_msg || r.data?.error?.message || (r.status ? `Meta said no (${r.status}).` : 'Meta did not answer.'), 200);

// Campaign, then ad set, then picture, then ad. Every one is PAUSED. Meta spends nothing until she turns it on.
export async function makeMeta(env, { product, pack, capCents, link, imageKey }) {
  const keys = await metaKeys(env);
  if (!keys) return { ok: false, say: 'Connect Meta first, on the Connections page.' };
  const bytes = await picture(env, imageKey);
  if (!bytes) return { ok: false, say: 'Add a photo to this box first.' };
  if (!(await claim(env, product.id, 'meta', capCents))) return { ok: false, say: TWICE };

  const act = `${META}/act_${keys.meta_ad_account.replace(/^act_/, '')}`;
  const token = keys.meta_token;
  const made = {};
  const stop = async (step, why) => {
    const some = Object.keys(made).length;
    if (some) await remember(env, product.id, 'meta', made, `Stopped at the ${step}.`);
    else await release(env, product.id, 'meta');
    const left = some ? ` What was made so far is paused in Ads Manager and spends nothing: ${Object.keys(made).join(', ')}.` : ' Nothing was made.';
    return { ok: false, say: `Meta stopped at the ${step}. ${why}${left}` };
  };
  const post = async (path, fields) => ask(`${act}/${path}`, form({ ...fields, access_token: token }));

  const campaign = await post('campaigns', {
    name: `${product.name} test`, objective: 'OUTCOME_SALES', status: 'PAUSED', special_ad_categories: [], is_adset_budget_sharing_enabled: 'false',
  });
  if (!campaign.data?.id) return stop('campaign', metaWhy(campaign));
  made.campaign = campaign.data.id;

  const adset = await post('adsets', {
    name: `${product.name} test`, campaign_id: made.campaign, daily_budget: String(capCents),
    targeting: { geo_locations: { countries: ['US'] } }, billing_event: 'IMPRESSIONS', optimization_goal: 'OFFSITE_CONVERSIONS',
    bid_strategy: 'LOWEST_COST_WITHOUT_CAP', promoted_object: { pixel_id: keys.meta_pixel, custom_event_type: 'PURCHASE' }, status: 'PAUSED',
  });
  if (!adset.data?.id) return stop('ad set', metaWhy(adset));
  made['ad set'] = adset.data.id;

  const image = await post('adimages', { bytes });
  const hash = Object.values(image.data?.images || {})[0]?.hash;
  if (!hash) return stop('picture', metaWhy(image));

  const creative = await post('adcreatives', {
    name: `${product.name} test`,
    object_story_spec: {
      page_id: keys.meta_page,
      link_data: { image_hash: hash, link, message: pack.meta, name: pack.headlines[0], call_to_action: { type: 'SHOP_NOW', value: { link } } },
    },
  });
  if (!creative.data?.id) return stop('ad words', metaWhy(creative));

  const ad = await post('ads', { name: `${product.name} test`, adset_id: made['ad set'], creative: { creative_id: creative.data.id }, status: 'PAUSED' });
  if (!ad.data?.id) return stop('ad', metaWhy(ad));
  made.ad = ad.data.id;

  await remember(env, product.id, 'meta', made, 'Made, paused.');
  return { ok: true, say: `Made on Meta, paused. It spends nothing until you turn it on in Ads Manager. Daily limit ${usd(capCents)}.` };
}

// TikTok: the campaign only, switched off. TikTok turns a campaign ON by default, so DISABLE is always sent.
export async function makeTikTok(env, { product, capCents }) {
  const keys = await tiktokKeys(env);
  if (!keys) return { ok: false, say: 'Connect TikTok first, on the Connections page.' };
  if (!(await claim(env, product.id, 'tiktok', capCents))) return { ok: false, say: TWICE };
  const budget = capCents >= 5000 ? { budget_mode: 'BUDGET_MODE_DAY', budget: capCents / 100 } : { budget_mode: 'BUDGET_MODE_INFINITE' };
  const r = await ask(`${TIKTOK}/campaign/create/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'Access-Token': keys.tiktok_token },
    body: JSON.stringify({ advertiser_id: keys.tiktok_advertiser, campaign_name: `${product.name} test`, objective_type: 'TRAFFIC', operation_status: 'DISABLE', ...budget }),
  });
  const id = r.data?.code === 0 ? r.data.data?.campaign_id : null;
  if (!id) {
    await release(env, product.id, 'tiktok');
    return { ok: false, say: `TikTok said no. ${clip(r.data?.message || (r.status ? `(${r.status})` : 'It did not answer.'), 200)} Nothing was made.` };
  }
  await remember(env, product.id, 'tiktok', { campaign: id }, 'Made, switched off.');
  const limit = capCents >= 5000 ? '' : ' TikTok does not take a campaign limit under 50 dollars, so set your daily limit on the ad group.';
  return { ok: true, say: `Made an empty campaign on TikTok, switched off. In TikTok Ads Manager, add your video and press publish only when you are ready.${limit}` };
}

export const madeRuns = (env, productId) => all(env, 'SELECT * FROM ad_runs WHERE product_id = ?1', productId);

// ---- scheduled posts through Postiz ----

export async function postizChannels(env) {
  const keys = await postizKeys(env);
  if (!keys) return null;
  const r = await ask(`${POSTIZ}/integrations`, { headers: { authorization: keys.postiz_key } });
  if (r.status !== 200 || !Array.isArray(r.data)) return [];
  return r.data.filter((c) => !c.disabled && /^(tiktok|instagram|instagram-standalone)$/.test(c.identifier))
    .map((c) => ({ id: String(c.id), name: String(c.name || c.identifier), kind: c.identifier }));
}

// "2026-12-25T19:00" typed as New York time, as the real moment it names.
export function easternToDate(local) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local || '')) return null;
  const wanted = Date.parse(`${local}:00Z`);
  if (Number.isNaN(wanted)) return null;
  const clock = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const shown = (t) => {
    const p = Object.fromEntries(clock.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
  };
  let t = wanted + (wanted - shown(wanted));
  t += wanted - shown(t);
  return new Date(t);
}

const POST_SETTINGS = {
  tiktok: { __type: 'tiktok', privacy_level: 'PUBLIC_TO_EVERYONE', duet: false, stitch: false, comment: true, autoAddMusic: 'no', brand_content_toggle: false, brand_organic_toggle: true, content_posting_method: 'DIRECT_POST' },
  instagram: { __type: 'instagram', post_type: 'post' },
  'instagram-standalone': { __type: 'instagram-standalone', post_type: 'post' },
};

export async function schedulePost(env, { productId, channels, pick, text, when, imageKey }) {
  const keys = await postizKeys(env);
  if (!keys) return { ok: false, say: 'Connect Postiz first, on the Connections page.' };
  const chosen = (channels || []).filter((c) => pick.includes(c.id));
  if (!chosen.length) return { ok: false, say: 'Pick at least one place to post.' };
  if (!text.trim()) return { ok: false, say: 'Write the words for your post.' };
  const date = easternToDate(when);
  if (!date || date.getTime() < now() + 5 * 60000) return { ok: false, say: 'Pick a day and time at least 5 minutes from now.' };
  const file = imageKey ? await env.MEDIA.get(imageKey) : null;
  if (!file) return { ok: false, say: 'Add a photo to this box first. TikTok and Instagram need one.' };
  // A post is public. A second press of the same one must not send it twice.
  const lock = `post-${(await sha256(`${chosen.map((c) => c.id).sort().join()}|${text}|${when}`)).slice(0, 16)}`;
  if (!(await claim(env, productId, lock, 0))) return { ok: false, say: 'You planned this same post a few minutes ago. Look in Postiz before you plan it again.' };

  const auth = { authorization: keys.postiz_key };
  const upload = new FormData();
  upload.append('file', new Blob([await new Response(file.body).arrayBuffer()], { type: file.httpMetadata?.contentType || 'image/jpeg' }), imageKey.split('/').pop());
  const up = await ask(`${POSTIZ}/upload`, { method: 'POST', headers: auth, body: upload });
  if (!up.data?.id || !up.data?.path) {
    await release(env, productId, lock);
    return { ok: false, say: 'Postiz did not take the photo. Nothing was planned.' };
  }

  const r = await ask(`${POSTIZ}/posts`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'schedule', date: date.toISOString(), shortLink: false, tags: [],
      posts: chosen.map((c) => ({ integration: { id: c.id }, value: [{ content: text, image: [{ id: up.data.id, path: up.data.path }] }], settings: POST_SETTINGS[c.kind] })),
    }),
  });
  if ((r.status !== 200 && r.status !== 201) || !Array.isArray(r.data)) return { ok: false, say: `Postiz did not plan the post (${r.status || 'no answer'}). Look in Postiz before you try again.` };
  return { ok: true, say: `Planned in Postiz for ${chosen.map((c) => c.name).join(' and ')}. You can change or delete it in Postiz.` };
}

// ---- telling Meta and TikTok about a real sale ----

const hashedEmail = async (email) => (email ? sha256(String(email).trim().toLowerCase()) : '');
export async function hashedPhone(phone) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 10) digits = `1${digits}`;
  return digits.length >= 11 ? sha256(digits) : '';
}

// Never for practice orders, and never for a buyer who asked not to be shared (no browser name is kept for them).
export async function sendPurchase(env, order, origin) {
  if (!order || order.test || !order.buyer_ua) return { sent: [] };
  const sent = [];
  const em = await hashedEmail(order.email);
  const ph = await hashedPhone(order.phone);
  const id = `order-${order.id}`;
  const value = order.total_cents / 100;
  const at = order.paid_at || now();

  const meta = await metaPixel(env);
  if (meta) {
    const user_data = { client_user_agent: order.buyer_ua, ...(em && { em: [em] }), ...(ph && { ph: [ph] }) };
    const r = await ask(`${META}/${meta.meta_pixel}/events`, form({
      access_token: meta.meta_token,
      data: [{ event_name: 'Purchase', event_time: Math.floor(at / 1000), event_id: id, action_source: 'website', event_source_url: `${origin}/thanks`, user_data, custom_data: { currency: 'USD', value } }],
    }));
    if (r.status === 200) sent.push('meta');
  }

  const tiktok = await tiktokKeys(env);
  if (tiktok) {
    const user = { ...(em && { email: em }), ...(ph && { phone_number: ph }) };
    const r = await ask(`${TIKTOK}/pixel/track/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Access-Token': tiktok.tiktok_token },
      body: JSON.stringify({
        pixel_code: tiktok.tiktok_pixel, event: 'CompletePayment', event_id: id, timestamp: new Date(at).toISOString(),
        context: { page: { url: `${origin}/thanks` }, user, user_agent: order.buyer_ua },
        properties: { currency: 'USD', value },
      }),
    });
    if (r.status === 200 && r.data?.code === 0) sent.push('tiktok');
  }
  return { sent };
}
