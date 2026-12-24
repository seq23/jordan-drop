// Stripe Checkout over the REST API (form-encoded). Docs: docs.stripe.com/api/checkout/sessions,
// docs.stripe.com/webhooks#verify-manually. The store never sees a card number.
import { readSecret, safeEqual } from './security.js';

const API = 'https://api.stripe.com/v1';

// A key saved on the Connections page wins over the Worker secret. A saved key that cannot be
// read is an error, never a silent fall back to another account.
export async function stripeKey(env) {
  return (await readSecret(env, 'stripe_secret')) || env.STRIPE_SECRET_KEY || '';
}
export const webhookSecret = async (env) => (await readSecret(env, 'stripe_webhook')) || env.STRIPE_WEBHOOK_SECRET || '';
// Anything that is not clearly a live key is test. No key at all is test too: nothing can be sold.
export const keyMode = (key) => (/^(sk|rk)_live_/.test(key || '') ? 'live' : 'test');

export function formEncode(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || v === '') continue;
    const name = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') formEncode(v, name, out);
    else out.append(name, String(v));
  }
  return out;
}

export async function stripeCall(env, method, path, body, { key, idempotencyKey } = {}) {
  const k = key || (await stripeKey(env));
  if (!k) return { ok: false, status: 0, error: 'Stripe is not connected yet.' };
  const headers = { authorization: `Bearer ${k}` };
  if (body) headers['content-type'] = 'application/x-www-form-urlencoded';
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
  try {
    const res = await fetch(API + path, { method, headers, body: body ? formEncode(body).toString() : undefined, signal: AbortSignal.timeout(20000) });
    const data = await res.json();
    if (!res.ok) return { ok: false, status: res.status, error: data?.error?.message || `Stripe said ${res.status}` };
    return { ok: true, status: res.status, data };
  } catch (e) {
    return { ok: false, status: 0, error: 'Stripe did not answer. Try again in a minute.' };
  }
}

export function sessionBody({ lines, shipping, origin, orderId, token, store }) {
  return {
    mode: 'payment',
    client_reference_id: String(orderId),
    success_url: `${origin}/thanks?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/bag`,
    metadata: { order_id: orderId, order_token: token },
    payment_intent_data: { description: `${store} order ${orderId}`, metadata: { order_id: orderId } },
    phone_number_collection: { enabled: true },
    shipping_address_collection: { allowed_countries: { 0: 'US' } },
    shipping_options: { 0: { shipping_rate_data: { type: 'fixed_amount', display_name: shipping ? 'Shipping' : 'Free shipping', fixed_amount: { amount: shipping, currency: 'usd' } } } },
    line_items: Object.fromEntries(lines.map((l, i) => [i, { quantity: l.qty, price_data: { currency: 'usd', unit_amount: l.price_cents, product_data: { name: l.name } } }])),
  };
}

export async function verifyWebhook(rawBody, header, secret, nowMs = Date.now()) {
  if (!secret || !header) return false;
  let t = '';
  const sigs = [];
  for (const part of header.split(',')) {
    const [k, v] = part.split('=');
    if (k?.trim() === 't') t = v;
    if (k?.trim() === 'v1') sigs.push(v);
  }
  if (!/^\d+$/.test(t) || !sigs.length) return false;
  if (Math.abs(nowMs / 1000 - Number(t)) > 300) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`${t}.${rawBody}`));
  const want = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return sigs.some((s) => safeEqual(s, want));
}
