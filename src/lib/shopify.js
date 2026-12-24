// Her Shopify shop, with her own app keys: put a product there, bring paid orders back into
// Orders, and tell Shopify when a box ships. Every answer here is Shopify's own; anything
// else (no answer, an error, a shape we do not know) is a failure, never a success.
// Shopify Admin GraphQL API 2026-10.
import { one, all, run, ask, html, lines, now, DAY, getSetting, setSetting } from './core.js';
import { readSecret, randomHex, safeEqual } from './security.js';
import { addressText, promisedBy } from './orders.js';

const API = '2026-10';
const PAGE = 8; // one Worker run may make 50 database calls; the next run takes the next page
const UNKNOWN_SHIP_DAYS = 30;

const no = (say) => ({ ok: false, say });

export async function connection(env) {
  const [shop, id, secret] = await Promise.all(['shopify_shop', 'shopify_client_id', 'shopify_secret'].map((n) => readSecret(env, n)));
  return shop && id && secret ? { shop, id, secret } : null;
}

// Trades her app keys for a day pass.
export async function door(c) {
  const r = await ask(`https://${c.shop}/admin/oauth/access_token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: c.id, client_secret: c.secret }).toString(),
  });
  return { status: r.status, token: r.status === 200 ? r.data?.access_token || '' : '' };
}

export async function gql(shop, token, query, variables = {}) {
  const r = await ask(`https://${shop}/admin/api/${API}/graphql.json`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-shopify-access-token': token },
    body: JSON.stringify({ query, variables }),
  });
  if (r.status === 0 || r.status >= 500) return { ok: false, status: r.status, why: 'We could not reach Shopify. Try again in a few minutes.' };
  if (r.status === 429 || r.data?.errors?.[0]?.extensions?.code === 'THROTTLED') return { ok: false, status: 429, why: 'Shopify is busy. Try again in a few minutes.' };
  if (r.data?.errors?.length || r.status !== 200 || !r.data?.data) {
    const denied = r.status === 401 || r.status === 403 || r.data?.errors?.some?.((e) => e.extensions?.code === 'ACCESS_DENIED');
    return { ok: false, status: r.status, why: denied ? 'Shopify says your app may not do that yet. Do every step under "Shopify" on the Set up page, then try again.' : 'Shopify said no.' };
  }
  return { ok: true, data: r.data.data };
}

// Keys to a ready connection, or the reason there is none.
async function open(env) {
  let c;
  try {
    c = await connection(env);
  } catch {
    return { ok: false, why: 'The saved Shopify key can not be read. Paste it again on Set up.' };
  }
  if (!c) return { ok: false, off: true, why: 'Connect Shopify on the Set up page first.' };
  const d = await door(c);
  if (!d.token) return { ok: false, why: d.status === 0 || d.status >= 500 ? 'We could not reach Shopify. Try again in a few minutes.' : 'Shopify did not take your key. Test it on the Set up page.' };
  return { ok: true, shop: c.shop, query: (q, v) => gql(c.shop, d.token, q, v) };
}

const userError = (list) => (list?.length ? String(list[0].message || 'Shopify said no.').slice(0, 200) : '');

// ---------- her product, on her Shopify ----------

function description(p) {
  const inside = lines(p.inside);
  return String(html`${p.description ? html`<p>${p.description}</p>` : ''}${inside.length ? html`<h3>What is inside</h3><ul>${inside.map((l) => html`<li>${l}</li>`)}</ul>` : ''}${p.who_for ? html`<h3>Who it is for</h3><p>${p.who_for}</p>` : ''}${p.skin_notes ? html`<h3>Shades and skin tones</h3><p>${p.skin_notes}</p>` : ''}`);
}

const SET = `mutation($input: ProductSetInput!, $identifier: ProductSetIdentifiers) {
  productSet(synchronous: true, input: $input, identifier: $identifier) {
    product { id variants(first: 1) { nodes { id } } }
    userErrors { field message }
  }
}`;

export async function publishProduct(env, p, origin) {
  if (!p || p.status !== 'live' || p.is_sample) return no('Only a box that is live on your shop, and not an example, can go to Shopify.');
  const s = await open(env);
  if (!s.ok) return no(s.why);

  // If she deleted it in Shopify (or connected a new store), make it again.
  let id = p.shopify_id || '';
  if (id) {
    const seen = await s.query('query($id: ID!) { product(id: $id) { id } }', { id });
    if (!seen.ok) return no(seen.why);
    if (!seen.data.product) id = '';
  }

  const picture = p.image && !p.image.startsWith('/art/') ? `${origin}${p.image.startsWith('/') ? p.image : `/img/${p.image}`}` : '';
  const input = {
    title: p.name, descriptionHtml: description(p), status: 'ACTIVE',
    productOptions: [{ name: 'Title', values: [{ name: 'Default Title' }] }],
    variants: [{ optionValues: [{ optionName: 'Title', name: 'Default Title' }], price: (p.price_cents / 100).toFixed(2), inventoryItem: { tracked: false } }],
    ...(picture ? { files: [{ originalSource: picture, contentType: 'IMAGE' }] } : {}),
  };
  const r = await s.query(SET, { input, identifier: id ? { id } : null });
  if (!r.ok) return no(r.why);
  const bad = userError(r.data.productSet?.userErrors);
  const made = r.data.productSet?.product;
  if (bad || !made?.id) return no(`Shopify did not take this box. ${bad}`.trim());
  await run(env, 'UPDATE products SET shopify_id = ?2, shopify_variant_id = ?3 WHERE id = ?1', p.id, made.id, made.variants?.nodes?.[0]?.id || '');

  // Put it on the online store too. If that part fails, say so: the box is not for sale there yet.
  const half = (why) => no(`The box is in your Shopify, but it is not on the online store yet. Turn it on in Shopify. ${why}`.trim());
  const pubs = await s.query('{ publications(first: 20) { nodes { id name } } }');
  if (!pubs.ok) return half(pubs.why);
  const store = pubs.data.publications?.nodes?.find((n) => n.name === 'Online Store');
  if (!store) return half('');
  const live = await s.query(`mutation($id: ID!, $input: [PublicationInput!]!) { publishablePublish(id: $id, input: $input) { userErrors { field message } } }`,
    { id: made.id, input: [{ publicationId: store.id }] });
  if (!live.ok) return half(live.why);
  const no2 = userError(live.data.publishablePublish?.userErrors);
  if (no2) return half(no2);
  return { ok: true, say: id ? 'Shopify has your latest words, price and photo.' : 'Done. This box is now on your Shopify store.' };
}

// ---------- orders coming back ----------

const ORDER = `id createdAt processedAt updatedAt test email cancelledAt displayFinancialStatus displayFulfillmentStatus
  currentTotalPriceSet { shopMoney { amount currencyCode } } currentSubtotalPriceSet { shopMoney { amount } } totalShippingPriceSet { shopMoney { amount } }
  shippingAddress { name address1 address2 city provinceCode zip countryCodeV2 phone }
  lineItems(first: 50) { nodes { title currentQuantity variant { id } originalUnitPriceSet { shopMoney { amount } } } }`;

const cents = (set) => Math.round(Number(set?.shopMoney?.amount || 0) * 100) || 0;

export const CANCEL_WITH_SUPPLIER = 'This order was canceled or refunded after you sent it to your supplier. Cancel it with them too.';

// Her boxes that are on Shopify, by Shopify's variant id.
const boxes = async (env) => new Map((await all(env, "SELECT id, slug, cost_cents, ship_days_min, ship_days_max, shopify_variant_id FROM products WHERE shopify_variant_id <> ''"))
  .map((p) => [p.shopify_variant_id, p]));

// One Shopify order into Orders. The same order can arrive any number of times.
export async function saveShopifyOrder(env, o, at = now(), ours = boxes(env)) {
  if (!o?.id) return { result: 'skipped' };
  const have = await one(env, "SELECT * FROM orders WHERE source = 'shopify' AND external_id = ?1", o.id);
  const gone = o.displayFinancialStatus === 'REFUNDED' ? 'refunded' : o.cancelledAt ? 'canceled' : '';
  const shipped = o.displayFulfillmentStatus === 'FULFILLED';

  if (!have) {
    if (gone || !['PAID', 'PARTIALLY_REFUNDED'].includes(o.displayFinancialStatus)) return { result: 'skipped' };
    if (o.currentTotalPriceSet?.shopMoney?.currencyCode !== 'USD') return { result: 'not_usd' };
  }

  const known = await ours;
  const items = (o.lineItems?.nodes || []).filter((l) => l.currentQuantity > 0).map((l) => {
    const p = known.get(l.variant?.id);
    return {
      id: p?.id || 0, qty: l.currentQuantity, name: String(l.title || 'Item').slice(0, 200), slug: p?.slug || '',
      price_cents: cents(l.originalUnitPriceSet), cost_cents: p?.cost_cents || 0,
      ship_days_min: p?.ship_days_min || 0, ship_days_max: p?.ship_days_max || UNKNOWN_SHIP_DAYS, ...(p ? {} : { cost_unknown: true }),
    };
  });
  const a = o.shippingAddress || {};
  const address = [addressText({ line1: a.address1, line2: a.address2, city: a.city, state: a.provinceCode, postal_code: a.zip }),
    a.countryCodeV2 && a.countryCodeV2 !== 'US' ? a.countryCodeV2 : ''].filter(Boolean).join('\n');

  if (!have) {
    const paid = Date.parse(o.processedAt || o.createdAt) || at;
    const meta = await run(env, `INSERT OR IGNORE INTO orders (token, status, email, name, phone, address, items, subtotal_cents, shipping_cents, total_cents, paid_at, promised_by, test, source, external_id, created_at, updated_at)
      VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,'shopify',?14,?15,?16)`,
    randomHex(16), shipped ? 'shipped' : 'new', o.email || '', a.name || '', a.phone || '', address, JSON.stringify(items),
    cents(o.currentSubtotalPriceSet), cents(o.totalShippingPriceSet), cents(o.currentTotalPriceSet), paid, promisedBy(paid, items), o.test ? 1 : 0,
    o.id, Date.parse(o.createdAt) || at, at);
    return { result: meta.changes ? 'added' : 'same' };
  }

  if (['refunded', 'canceled'].includes(have.status)) return { result: 'same' };
  const open_ = ['new', 'sent'].includes(have.status);
  const status = gone || (shipped && open_ ? 'shipped' : have.status);
  const issue = gone && have.status === 'sent' ? CANCEL_WITH_SUPPLIER : have.issue;
  if (open_ && !gone) {
    // She can still change what she sends, so keep the address and the items current.
    await run(env, 'UPDATE orders SET status = ?2, issue = ?3, name = ?4, phone = ?5, address = ?6, items = ?7, total_cents = ?8, updated_at = ?9 WHERE id = ?1',
      have.id, status, issue, a.name || have.name, a.phone || have.phone, address || have.address, JSON.stringify(items), cents(o.currentTotalPriceSet), at);
  } else if (status !== have.status) {
    await run(env, 'UPDATE orders SET status = ?2, issue = ?3, updated_at = ?4 WHERE id = ?1', have.id, status, issue, at);
  }
  return { result: 'updated' };
}

// The backup for the instant alerts: everything Shopify changed since we last looked.
export async function pullOrders(env, at = now()) {
  const note = async (ok, say) => {
    await setSetting(env, 'shopify_sync', JSON.stringify({ at, ok, say }));
    return { ok, say };
  };
  const s = await open(env);
  if (s.off) return { ok: true, off: true };
  if (!s.ok) return note(false, s.why);

  const since = Number(await getSetting(env, 'shopify_since')) || at - 60 * DAY; // Shopify shows 60 days
  let page = null;
  try { page = JSON.parse((await getSetting(env, 'shopify_page')) || 'null'); } catch { /* start over */ }
  const started = page?.started || at;
  const r = await s.query(`query($q: String!, $after: String) { orders(first: ${PAGE}, after: $after, query: $q, sortKey: UPDATED_AT) { nodes { ${ORDER} } pageInfo { hasNextPage endCursor } } }`,
    { q: `updated_at:>'${new Date(since).toISOString()}'`, after: page?.after || null });
  if (!r.ok || !r.data.orders?.nodes) return note(false, r.why || 'Shopify sent an answer we could not read.');

  let foreign = 0;
  const ours = r.data.orders.nodes.length ? await boxes(env) : new Map();
  for (const o of r.data.orders.nodes) if ((await saveShopifyOrder(env, o, at, ours)).result === 'not_usd') foreign += 1;
  if (r.data.orders.pageInfo?.hasNextPage) {
    await setSetting(env, 'shopify_page', JSON.stringify({ after: r.data.orders.pageInfo.endCursor, started }));
  } else {
    await setSetting(env, 'shopify_page', '');
    await setSetting(env, 'shopify_since', String(started - 5 * 60000));
  }
  return note(true, foreign ? 'Some orders were not in US dollars. Look for them in Shopify.' : '');
}

export async function resetSync(env) {
  for (const k of ['shopify_since', 'shopify_page', 'shopify_sync']) await setSetting(env, k, '');
}

// ---------- instant alerts ----------

export async function verifyShopifyHmac(bytes, header, secret) {
  if (!header || !secret) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes));
  return safeEqual(header, btoa(String.fromCharCode(...sig)));
}

// Returns the status to answer with. Shopify sends it again after any error.
export async function webhook(env, req) {
  let c;
  try { c = await connection(env); } catch { c = null; }
  if (!c) return 503;
  const bytes = await req.arrayBuffer();
  if (!(await verifyShopifyHmac(bytes, req.headers.get('x-shopify-hmac-sha256'), c.secret))) return 401;
  let body = null;
  try { body = JSON.parse(new TextDecoder().decode(bytes)); } catch { /* refused below */ }
  const id = body?.admin_graphql_api_id;
  if (!/^gid:\/\/shopify\/Order\/\d+$/.test(id || '')) return 400;
  // We keep only the order number from the alert and ask Shopify for the order itself.
  const s = await open(env);
  if (!s.ok) return 503;
  const r = await s.query(`query($id: ID!) { order(id: $id) { ${ORDER} } }`, { id });
  if (!r.ok) return 503;
  if (r.data.order) await saveShopifyOrder(env, r.data.order);
  return 200;
}

// Called after she saves her keys. A failure here is fine: the 15 minute check still runs.
export async function listen(env, origin) {
  await resetSync(env);
  const s = await open(env);
  if (!s.ok) return false;
  for (const topic of ['ORDERS_PAID', 'ORDERS_UPDATED']) {
    const r = await s.query(`mutation($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) { webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) { userErrors { field message } } }`,
      { topic, sub: { uri: `${origin}/shopify/webhook` } });
    if (!r.ok) return false;
    const bad = userError(r.data.webhookSubscriptionCreate?.userErrors);
    if (bad && !/already been taken/i.test(bad)) return false;
  }
  return true;
}

// ---------- shipped ----------

export async function sendTracking(env, order, tracking) {
  const s = await open(env);
  if (!s.ok) return no(s.why);
  const r = await s.query('query($id: ID!) { order(id: $id) { fulfillmentOrders(first: 10) { nodes { id status } } } }', { id: order.external_id });
  if (!r.ok) return no(r.why);
  const waiting = (r.data.order?.fulfillmentOrders?.nodes || []).filter((n) => ['OPEN', 'IN_PROGRESS'].includes(n.status));
  if (!waiting.length) return no('Shopify shows nothing left to ship on this order.');
  const t = String(tracking || '').trim();
  const fulfillment = {
    notifyCustomer: true,
    lineItemsByFulfillmentOrder: waiting.map((n) => ({ fulfillmentOrderId: n.id })),
    ...(t ? { trackingInfo: /^https:\/\//.test(t) ? { url: t } : { number: t } } : {}),
  };
  const m = await s.query('mutation($fulfillment: FulfillmentInput!) { fulfillmentCreate(fulfillment: $fulfillment) { fulfillment { id } userErrors { field message } } }', { fulfillment });
  if (!m.ok) return no(m.why);
  const bad = userError(m.data.fulfillmentCreate?.userErrors);
  if (bad || !m.data.fulfillmentCreate?.fulfillment?.id) return no(bad || 'Shopify did not mark it shipped.');
  return { ok: true, say: 'Shopify marked it shipped and emails the buyer.' };
}
