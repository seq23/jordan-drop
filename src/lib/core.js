// HTML, responses, DB and settings helpers.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Tagged template: every ${value} is escaped unless it is already Html (or a list of it).
export class Html { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Html(String(s));
export function html(strings, ...values) {
  const out = values.map((v) => {
    if (v === null || v === undefined || v === false) return '';
    if (v instanceof Html) return v.s;
    if (Array.isArray(v)) return v.map((x) => (x instanceof Html ? x.s : esc(x))).join('');
    return esc(v);
  });
  return new Html(strings.reduce((a, s, i) => a + s + (out[i] ?? ''), ''));
}

// A box she typed one thing per line.
export const lines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);

// One request to another company, never throws. status 0 means we got no answer.
export async function ask(url, init = {}) {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  } catch {
    return { status: 0, data: null };
  }
}

export const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; form-action 'self' https://checkout.stripe.com; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'strict-transport-security': 'max-age=31536000',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

// Only shop pages that carry the Meta Pixel get to load it.
export const PIXEL_CSP = SECURITY_HEADERS['content-security-policy']
  .replace("script-src 'self'", "script-src 'self' https://connect.facebook.net")
  .replace("img-src 'self' data:", "img-src 'self' data: https://www.facebook.com")
  .replace("connect-src 'self'", "connect-src 'self' https://www.facebook.com https://connect.facebook.net");

export function page(body, { status = 200, headers = {} } = {}) {
  return new Response('<!doctype html>' + body.toString(), {
    status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS, ...headers },
  });
}
export const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
export function redirect(to, cookies = []) {
  const h = new Headers({ location: to, 'cache-control': 'no-store' });
  for (const c of cookies) h.append('set-cookie', c);
  return new Response(null, { status: 303, headers: h });
}
export function cookies(req) {
  const out = {};
  for (const part of (req.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export const now = () => Date.now();
export const DAY = 86400000;
export const fmtDate = (ms) => (ms ? new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' }) : '');

// D1
export const all = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results;
export const one = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).first();
export const run = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).run()).meta;

export const DEFAULTS = {
  store_name: 'DOLLED', owner_name: 'Jordan', contact_email: '', owner_email: '', business_address: '', business_state: '',
  shipping_cents: '595', free_shipping_over_cents: '7500', owner_photo: '',
};
export async function settings(env) {
  const out = { ...DEFAULTS };
  for (const r of await all(env, 'SELECT k, v FROM settings')) out[r.k] = r.v;
  return out;
}
export const setSetting = (env, k, v) => run(env, 'INSERT INTO settings (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2', k, String(v));
export const getSetting = async (env, k) => (await one(env, 'SELECT v FROM settings WHERE k = ?1', k))?.v ?? DEFAULTS[k] ?? '';

export const slugify = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'item';
export const clip = (s, n) => String(s ?? '').trim().slice(0, n);

// A POST that is not a form (a bot's bare request, a cut-off upload) is the sender's mistake, not ours.
export class NotAForm extends Error {}
export const readForm = (req) => req.formData().catch(() => { throw new NotAForm(); });
