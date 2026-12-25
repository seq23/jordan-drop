// A shop in memory: the real Worker, the real SQL schema (node:sqlite), and a fake Stripe.
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { makeLink } from '../src/lib/security.js';

const DIR = new URL('../migrations/', import.meta.url);
const SCHEMA = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(new URL(f, DIR), 'utf8')).join('\n');

function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  const stmt = (sql, args) => {
    // D1 numbers its placeholders (?1, ?2) and may use one twice.
    const names = [];
    const text = sql.replace(/\?(\d+)/g, (_, n) => { names.push(Number(n)); return '?'; });
    const bound = names.length ? names.map((n) => args[n - 1]) : args;
    const values = bound.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v));
    return {
      bind: (...next) => stmt(sql, next),
      async all() { return { results: db.prepare(text).all(...values).map((r) => ({ ...r })) }; },
      async first() { const r = db.prepare(text).get(...values); return r ? { ...r } : null; },
      async run() { const r = db.prepare(text).run(...values); return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } }; },
    };
  };
  return { prepare: (sql) => stmt(sql, []), raw: db };
}

export function makeShop(extra = {}) {
  const media = new Map();
  const env = {
    DB: d1(),
    MEDIA: {
      async put(k, v, o) { media.set(k, { v, o }); },
      async head(k) { return media.has(k) ? {} : null; },
      async get(k) { const f = media.get(k); return f ? { body: f.v, httpMetadata: f.o.httpMetadata, httpEtag: '"x"', writeHttpMetadata() {} } : null; },
    },
    AI: { async run() { throw new Error('no AI in tests'); } },
    ENCRYPTION_KEY: 'test-only-encryption-key',
    ...extra,
  };
  const jar = { cookie: '', csrf: '' };
  async function req(path, { method = 'GET', form, body, headers = {}, anon = false } = {}) {
    const h = { ...headers };
    if (!anon && jar.cookie) h.cookie = jar.cookie;
    let send = body;
    if (form) {
      method = 'POST';
      send = form instanceof FormData ? form : new URLSearchParams(form);
    }
    const waits = [];
    const res = await worker.fetch(new Request('https://shop.test' + path, { method, headers: h, body: send, redirect: 'manual' }), env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits.splice(0));
    const set = res.headers.get('set-cookie');
    if (!anon && set) jar.cookie = set.split(';')[0];
    const text = await res.text();
    return { status: res.status, text, location: res.headers.get('location'), headers: res.headers };
  }
  // Sign in the way she does the first time, and keep the form token from a real page.
  async function signIn() {
    const key = await makeLink(env, 'setup');
    await req('/admin/setup', { form: { key, email: 'owner@example.com', passcode: 'blush-123', again: 'blush-123' } });
    const home = await req('/admin/start');
    jar.csrf = home.text.match(/name="csrf" value="([^"]+)"/)?.[1] || '';
  }
  const post = (path, fields = {}) => req(path, { form: { csrf: jar.csrf, ...fields } });
  const rows = (sql, ...args) => env.DB.raw.prepare(sql).all(...args).map((r) => ({ ...r }));
  return { env, req, post, signIn, rows, jar, media };
}

// Replaces fetch for one test. `answer(method, url, params)` returns { status, body } or throws.
export async function withFetch(answer, work) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    const params = new URLSearchParams(typeof init.body === 'string' && !init.body.startsWith('{') ? init.body : '');
    calls.push({ method, url: String(url), params, body: init.body, headers: init.headers || {} });
    const out = await answer(method, new URL(String(url)), params);
    return new Response(JSON.stringify(out.body ?? {}), { status: out.status ?? 200, headers: { 'content-type': 'application/json' } });
  };
  try { return await work(calls); } finally { globalThis.fetch = real; }
}
