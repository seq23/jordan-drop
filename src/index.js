import { page, redirect, cookies, one, all, run, settings as loadSettings, json, now, clip, setSetting, getSetting, PIXEL_CSP, readForm, NotAForm } from './lib/core.js';
import { adTag, tagOrder, metaPixel, sendPurchase } from './lib/ads.js';
import { priceBag, MAX_QTY } from './lib/money.js';
import { sameOrigin, allow, clientIp, getSession, safeEqual } from './lib/security.js';
import { stripeKey, webhookSecret, verifyWebhook, keyMode, stripeCall, sessionBody } from './lib/stripe.js';
import { createPending, markPaid, getOrder, delayReply, refundOrder, autoRefund } from './lib/orders.js';
import { canReview, reviewsFor, reviewedProducts, submitReview } from './lib/reviews.js';
import { seedSamples } from './lib/sample.js';
import { joinDrop, stopDrop } from './lib/drop.js';
import { searchOn, indexNowKey } from './lib/indexnow.js';
import { fill, context } from './lib/templates.js';
import { sendEmail } from './lib/email.js';
import * as shop from './pages/shop.js';
import { legal, LEGAL_PATHS } from './pages/legal.js';
import { admin } from './admin/index.js';
import { webhook as shopifyWebhook, pullOrders, connection as shopifyConnection } from './lib/shopify.js';
import { whopWebhook, pullWhop, connection as whopConnection } from './lib/whop.js';

const BAG_COOKIE = 'bag';
const cookie = (name, value, maxAge) => `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

export function readBag(req) {
  return String(cookies(req)[BAG_COOKIE] || '').split(/[,]|%2C/i)
    .map((x) => x.split(/:|%3A/i).map(Number))
    .filter(([id, qty]) => Number.isInteger(id) && id > 0 && Number.isInteger(qty) && qty > 0)
    .slice(0, 20)
    .map(([id, qty]) => ({ id, qty: Math.min(qty, MAX_QTY) }));
}
const writeBag = (items) => cookie(BAG_COOKIE, items.map((i) => `${i.id}:${i.qty}`).join(','), items.length ? 2592000 : 0);

const liveProducts = (env) => all(env, "SELECT * FROM products WHERE status = 'live' ORDER BY is_sample, id");

async function ensureSeeded(env) {
  if (await getSetting(env, 'seeded')) return;
  await seedSamples(env);
  await setSetting(env, 'seeded', '1');
}

// A paid order gets its confirmation once: markPaid answers "paid" only the first time.
async function onPaid(env, order, origin) {
  const settings = await loadSettings(env);
  const mail = fill('order-confirmed', context({ settings, origin, order }));
  await sendEmail(env, { to: order.email, subject: mail.subject, body: mail.body, orderId: order.id, kind: 'order-confirmed' });
  // Telling an ad account about a sale must never undo the sale.
  try { await sendPurchase(env, order, origin); } catch (err) { console.log('purchase not sent', err?.message); }
}

// Shop pages only: never a page whose address holds an order, review or payment link.
const adPage = (path) => path === '/' || path.startsWith('/p/') || ['/links', '/drop', '/bag'].includes(path);

// An ad link is remembered for 7 days, and a connected Meta Pixel counts the visit.
async function forAds(env, req, url, res) {
  if (req.method !== 'GET' || res.status !== 200 || !adPage(url.pathname)) return res;
  const tag = adTag(url);
  if (tag) res.headers.append('set-cookie', cookie('ad', tag, 7 * 86400));
  if (req.headers.get('sec-gpc') === '1') return res;
  const keys = await metaPixel(env);
  if (!keys || !/^[0-9]+$/.test(keys.meta_pixel)) return res;
  const body = (await res.text()).replace('</body>', `<script src="/pixel.js" data-pixel="${keys.meta_pixel}" defer></script></body>`);
  const headers = new Headers(res.headers);
  headers.set('content-security-policy', PIXEL_CSP);
  return new Response(body, { status: res.status, headers });
}

// Anyone may ask whether checkout is up. That only reads the Stripe key and opens nothing.
async function checkoutUp(env) {
  let cached = null;
  try { cached = JSON.parse((await getSetting(env, 'checkout_health')) || 'null'); } catch { /* read it again */ }
  if (cached && now() - cached.at < 10 * 60000) return cached;
  const result = { at: now(), ok: false, mode: 'none', onSale: (await liveProducts(env)).filter((x) => x.in_stock).length };
  const key = await stripeKey(env);
  if (key) {
    result.mode = keyMode(key);
    result.ok = result.onSale > 0 && (await stripeCall(env, 'GET', '/balance', null, { key })).ok;
  }
  await setSetting(env, 'checkout_health', JSON.stringify(result));
  return result;
}

// Opening a real checkout for every product makes things in Stripe, so only the holder of HEALTH_KEY may ask.
async function openEveryCheckout(env, origin) {
  const result = { at: now(), ok: false, mode: 'none', products: [] };
  const key = await stripeKey(env);
  if (!key) return result;
  result.mode = keyMode(key);
  const settings = await loadSettings(env);
  for (const p of (await liveProducts(env)).filter((x) => x.in_stock)) {
    const priced = priceBag([{ id: p.id, qty: 1 }], [p], settings);
    const r = await stripeCall(env, 'POST', '/checkout/sessions', sessionBody({ ...priced, origin, orderId: `health-${p.id}`, token: 'health', store: settings.store_name }), { key });
    result.products.push({ slug: p.slug, ok: Boolean(r.ok && r.data?.url) });
  }
  result.ok = result.products.length > 0 && result.products.every((p) => p.ok);
  return result;
}

async function storefront(req, env, url, ctx) {
  const { pathname: path } = url;
  const method = req.method;
  const origin = url.origin;

  if (path === '/shopify/webhook' && method === 'POST') return new Response(null, { status: await shopifyWebhook(env, req) });
  if (path === '/whop/webhook' && method === 'POST') return new Response(null, { status: await whopWebhook(env, req) });

  if (path === '/stripe/webhook' && method === 'POST') {
    const secret = await webhookSecret(env);
    if (!secret) return json({ error: 'webhook not set up' }, 503);
    const body = await req.text();
    if (!(await verifyWebhook(body, req.headers.get('stripe-signature'), secret, now()))) return json({ error: 'bad signature' }, 400);
    let event = null;
    try { event = JSON.parse(body); } catch { /* refused below */ }
    if (!event?.data?.object) return json({ error: 'bad body' }, 400);
    if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)) {
      const r = await markPaid(env, event.data.object);
      if (r.result === 'paid') await onPaid(env, r.order, origin);
    }
    return json({ received: true });
  }

  if (path === '/api/health/checkout') {
    const sent = req.headers.get('x-health-key') || '';
    const full = !!env.HEALTH_KEY && safeEqual(sent, env.HEALTH_KEY);
    const h = full ? await openEveryCheckout(env, origin) : await checkoutUp(env);
    return json(h, h.ok ? 200 : 503);
  }

  if (path === '/robots.txt') {
    return new Response(`User-agent: *\nDisallow: /admin\nDisallow: /bag\nDisallow: /order\nDisallow: /review\nDisallow: /thanks\nSitemap: ${origin}/sitemap.xml\n`, { headers: { 'content-type': 'text/plain' } });
  }

  if (searchOn(env) && /^\/[a-f0-9]{32}\.txt$/.test(path)) {
    const key = await indexNowKey(env);
    return path === `/${key}.txt` ? new Response(key, { headers: { 'content-type': 'text/plain; charset=utf-8' } }) : new Response('Not found', { status: 404 });
  }

  if (path.startsWith('/img/')) {
    const key = path.slice(5);
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(key)) return new Response('Not found', { status: 404 });
    const file = await env.MEDIA.get(key);
    if (!file) return new Response('Not found', { status: 404 });
    return new Response(file.body, { headers: { 'content-type': file.httpMetadata?.contentType || 'application/octet-stream', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' } });
  }

  await ensureSeeded(env);
  const settings = await loadSettings(env);
  const key = await stripeKey(env);
  const mode = key ? keyMode(key) : 'test';
  const bag = readBag(req);
  const count = bag.reduce((n, i) => n + i.qty, 0);
  const base = { settings, origin, mode, count };
  const missing = (title, text) => shop.notFound({ settings, mode, title, text });

  if (path === '/sitemap.xml') {
    const urls = ['/', '/drop', ...(await liveProducts(env)).map((p) => `/p/${p.slug}`), '/links', ...LEGAL_PATHS.map((p) => `/${p}`)];
    return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${origin}${u}</loc></url>`).join('')}</urlset>`, { headers: { 'content-type': 'application/xml' } });
  }

  if (method === 'POST' && !sameOrigin(req)) return new Response('Please go back and try again.', { status: 403 });

  if (method === 'GET' || method === 'HEAD') {
    if (path === '/') {
      const res = shop.home({ ...base, products: await liveProducts(env) });
      // A friend who arrives by her friend link is remembered for 90 days, so a review says so.
      if (url.searchParams.get('f') === '1') res.headers.append('set-cookie', cookie('friend', '1', 90 * 86400));
      return res;
    }
    if (path.startsWith('/p/')) {
      const p = await one(env, 'SELECT * FROM products WHERE slug = ?1', path.slice(3));
      const preview = url.searchParams.has('preview') && Boolean(await getSession(env, req));
      if (!p || (p.status !== 'live' && !preview)) return missing('That item is gone', 'It may have sold out.');
      return shop.product({ ...base, p, reviews: await reviewsFor(env, p.id, { includeTest: mode !== 'live' }), preview: p.status !== 'live' });
    }
    if (path === '/drop') return shop.drop({ ...base });
    if (path === '/links') return shop.links({ ...base, products: await liveProducts(env) });
    if (LEGAL_PATHS.includes(path.slice(1))) return legal({ ...base, name: path.slice(1) });
    if (path === '/bag') {
      const priced = priceBag(bag, await liveProducts(env), settings);
      return shop.bag({ ...base, priced });
    }
    if (path === '/thanks') {
      const id = url.searchParams.get('session_id') || '';
      if (!/^cs_[a-zA-Z0-9_]+$/.test(id) || !(await allow(env, `thanks:${clientIp(req)}`, 30))) return missing();
      const found = await one(env, 'SELECT * FROM orders WHERE stripe_session_id = ?1', id);
      if (!found) return missing('We cannot find that order', 'Check the link in your email.');
      if (!found.paid_at) {
        const r = await stripeCall(env, 'GET', `/checkout/sessions/${id}`);
        if (r.ok) {
          const paid = await markPaid(env, r.data);
          if (paid.result === 'paid') await onPaid(env, paid.order, origin);
        }
      }
      const order = await getOrder(env, found.id);
      const res = shop.thanks({ ...base, order });
      if (order.paid_at) res.headers.append('set-cookie', writeBag([]));
      return res;
    }
    const orderPath = path.match(/^\/order\/(\d+)$/);
    if (orderPath) {
      const order = await getOrder(env, Number(orderPath[1]));
      if (!order || !safeEqual(url.searchParams.get('t') || '', order.token) || !order.paid_at) return missing('We cannot find that order', 'Check the link in your email.');
      const done = await reviewedProducts(env, order.id);
      const reviewable = canReview(order) && JSON.parse(order.items).some((l) => !done.has(l.id));
      return shop.orderStatus({ ...base, order, reviewable, flash: url.searchParams.get('ok') || '' });
    }
    const reviewPath = path.match(/^\/review\/([a-f0-9]{32})$/);
    if (reviewPath) {
      const order = await one(env, 'SELECT * FROM orders WHERE token = ?1 AND paid_at IS NOT NULL', reviewPath[1]);
      if (!order) return missing('That review link does not work', 'Check the link in your email.');
      return shop.review({ ...base, order, done: await reviewedProducts(env, order.id), open: canReview(order) });
    }
    return missing();
  }

  if (method !== 'POST') return new Response('Not allowed', { status: 405 });
  const form = await readForm(req);

  if (path === '/bag/add' || path === '/bag/update') {
    const id = Number(form.get('id'));
    const product = await one(env, "SELECT id FROM products WHERE id = ?1 AND status = 'live' AND in_stock = 1", id);
    let items = [...bag];
    const at = items.findIndex((i) => i.id === id);
    if (path === '/bag/add' && product) {
      if (at >= 0) items[at] = { id, qty: Math.min(items[at].qty + 1, MAX_QTY) };
      else items.push({ id, qty: 1 });
    } else if (path === '/bag/update' && at >= 0) {
      const qty = Math.max(0, Math.min(MAX_QTY, Math.trunc(Number(form.get('qty')) || 0)));
      if (qty) items[at] = { id, qty };
      else items.splice(at, 1);
    }
    return redirect('/bag', [writeBag(items)]);
  }

  if (path === '/drop' || path === '/drop/stop') {
    const leaving = path === '/drop/stop';
    const bucket = leaving ? 'drop-stop' : 'drop';
    if (!(await allow(env, `${bucket}:${clientIp(req)}`, 5, 60 * 60 * 1000))) return shop.drop({ ...base, error: 'Too many tries. Wait an hour, then try again.', status: 429 });
    const phone = clip(form.get('phone'), 30);
    const r = leaving ? await stopDrop(env, phone)
      : await joinDrop(env, { name: form.get('name'), phone, agreed: form.get('agree') === '1', store: settings.store_name });
    if (!r.ok) return shop.drop({ ...base, error: r.error, status: 400 });
    return shop.drop({ ...base, note: leaving ? 'Done. That number will not get texts from us.' : 'You are on the list. If you asked us to stop before, write to us to come back.' });
  }

  if (path === '/checkout') {
    const products = await liveProducts(env);
    const priced = priceBag(bag, products, settings);
    const fail = (error) => shop.bag({ ...base, priced, error, status: 409 });
    if (!priced.lines.length) return redirect('/bag');
    if (!(await allow(env, `checkout:${clientIp(req)}`, 10))) return fail('Too many tries. Wait a few minutes, then try again.');
    if (!key) return fail('Check out is not turned on yet. Please come back soon.');
    const hasSample = priced.lines.some((l) => products.find((p) => p.id === l.id)?.is_sample);
    if (mode === 'live' && hasSample) return fail('A practice item is in your bag. Take it out to check out.');
    const friend = cookies(req).friend === '1';
    const order = await createPending(env, priced, { friend, test: mode !== 'live' });
    // A browser that says "do not share" keeps no browser name, so nothing is ever sent for it.
    await tagOrder(env, order.id, { tag: cookies(req).ad, userAgent: req.headers.get('sec-gpc') === '1' ? '' : req.headers.get('user-agent') });
    const r = await stripeCall(env, 'POST', '/checkout/sessions', sessionBody({ ...priced, origin, orderId: order.id, token: order.token, store: settings.store_name }), { idempotencyKey: `order-${order.token}` });
    if (!r.ok || !r.data?.url) {
      await run(env, "UPDATE orders SET status = 'canceled' WHERE id = ?1", order.id);
      console.log('checkout failed', r.status, r.error);
      return fail('Check out did not open. You were not charged. Please try again.');
    }
    await run(env, 'UPDATE orders SET stripe_session_id = ?2 WHERE id = ?1', order.id, r.data.id);
    return redirect(r.data.url);
  }

  const orderPost = path.match(/^\/order\/(\d+)$/);
  if (orderPost) {
    const order = await getOrder(env, Number(orderPost[1]));
    if (!order || !safeEqual(String(form.get('t') || ''), order.token)) return missing();
    const reply = String(form.get('reply') || '');
    const saved = await delayReply(env, order, reply);
    let note = saved ? 'Got it. Your order stays on.' : 'We could not change this order. Please write to us.';
    if (saved && reply === 'cancel') {
      const refund = await refundOrder(env, await getOrder(env, order.id));
      note = refund.ok ? 'Canceled. Your money is on its way back.' : 'Canceled. We will send your money back within 7 days.';
    }
    return redirect(`/order/${order.id}?t=${order.token}&ok=${encodeURIComponent(note)}`);
  }

  const reviewPost = path.match(/^\/review\/([a-f0-9]{32})$/);
  if (reviewPost) {
    const order = await one(env, 'SELECT * FROM orders WHERE token = ?1 AND paid_at IS NOT NULL', reviewPost[1]);
    if (!order) return missing();
    if (!(await allow(env, `review:${clientIp(req)}`, 20))) return missing('Please slow down', 'Wait a few minutes, then try again.');
    const r = await submitReview(env, order, {
      productId: form.get('product_id'), rating: form.get('rating'), body: clip(form.get('body'), 1000),
      name: clip(form.get('name'), 40), friendSelf: form.get('friend') === '1',
    });
    if (!r.ok) return shop.review({ ...base, order, done: await reviewedProducts(env, order.id), open: canReview(order), error: r.error });
    return redirect(`/review/${order.token}`);
  }

  return missing();
}

// The buyer is told about an automatic refund the same way as any other message: the outbox first.
async function refundOverdue(env) {
  const store = await loadSettings(env);
  for (const r of await autoRefund(env)) {
    if (!r.ok) { console.log(JSON.stringify({ autoRefund: 'failed', order: r.order.id, why: r.error })); continue; }
    const msg = fill('refunded', context({ settings: store, origin: '', order: r.order }));
    if (r.order.email) await sendEmail(env, { to: r.order.email, subject: msg.subject, body: msg.body, orderId: r.order.id, kind: 'refunded' });
  }
}

// The backup for the instant alerts from Shopify and Whop. It does nothing for a shop she has not connected.
// One run has only so many database calls, so when both are connected they take turns, 15 minutes each.
async function pullShops(env, at) {
  const both = !!(await shopifyConnection(env)) && !!(await whopConnection(env));
  const turn = Math.floor(at / 900000) % 2;
  const runs = [];
  if (!both || turn === 0) runs.push(pullOrders(env));
  if (!both || turn === 1) runs.push(pullWhop(env));
  await Promise.all(runs);
}

// Hidden from search until she says go. The variable SHOW_IN_SEARCH=yes lets Google and Bing list the shop.
function searchGate(res, env) {
  if (env.SHOW_IN_SEARCH === 'yes') return res;
  const out = new Response(res.body, res);
  out.headers.set('x-robots-tag', 'noindex');
  return out;
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(refundOverdue(env));
    ctx.waitUntil(pullShops(env, event?.scheduledTime || Date.now()));
  },
  async fetch(req, env, ctx) {
    return searchGate(await handle(req, env, ctx), env);
  },
};

async function handle(req, env, ctx) {
  const url = new URL(req.url);
  try {
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return await admin(req, env, url, ctx);
    return await forAds(env, req, url, await storefront(req, env, url, ctx));
  } catch (err) {
    if (err instanceof NotAForm) return new Response('Send this as a form.', { status: 400 });
    console.log('error', url.pathname, err?.stack || String(err));
    return page('<meta name="viewport" content="width=device-width,initial-scale=1"><title>Oops</title><link rel="stylesheet" href="/style.css"><main class="wrap"><h1>Something went wrong</h1><p>Nothing was lost. Go back and try again in a minute.</p><p><a href="/">Back to the start</a></p></main>', { status: 500 });
  }
}
