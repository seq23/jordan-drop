// Passcode, sessions, rate limits and encryption of the keys Jordan pastes in.
import { run, one, getSetting, setSetting, cookies, now } from './core.js';

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => new Uint8Array((s.match(/../g) || []).map((h) => parseInt(h, 16)));
export const randomHex = (n = 16) => hex(crypto.getRandomValues(new Uint8Array(n)));
export const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));

export function safeEqual(a, b) {
  const x = enc.encode(String(a)), y = enc.encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i % (y.length || 1)];
  return diff === 0;
}

const ITERATIONS = 100000; // the Workers runtime refuses more
async function derive(passcode, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(passcode), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unhex(saltHex), iterations: ITERATIONS }, key, 256));
}
export async function setPasscode(env, passcode) {
  const salt = randomHex(16);
  await setSetting(env, 'passcode_hash', salt + ':' + (await derive(passcode, salt)));
}
export async function checkPasscode(env, passcode) {
  const [salt, want] = (await getSetting(env, 'passcode_hash')).split(':');
  if (!salt || !want) return false;
  return safeEqual(await derive(passcode, salt), want);
}
export const hasPasscode = async (env) => (await getSetting(env, 'passcode_hash')) !== '';

// True when this attempt is allowed. Counts the attempt.
export async function allow(env, key, max, windowMs = 15 * 60000) {
  const t = now();
  const row = await one(env,
    `INSERT INTO rate_limits (k, window_start, n) VALUES (?1, ?2, 1)
     ON CONFLICT(k) DO UPDATE SET
       n = CASE WHEN window_start <= ?2 - ?3 THEN 1 ELSE n + 1 END,
       window_start = CASE WHEN window_start <= ?2 - ?3 THEN ?2 ELSE window_start END
     RETURNING n`, key, t, windowMs);
  return row.n <= max;
}
export const clientIp = (req) => req.headers.get('cf-connecting-ip') || 'unknown';

// The setup link never runs out (her ruling 25 Dec 2026): it opens as often as she taps it and stops only once her
// passcode is made. A new-passcode link lasts 1 hour. Only the hash is kept.
export const NEVER = 100 * 365 * 86400000;
export const LINK_LIFE = { setup: NEVER, reset: 3600000 };
export async function makeLink(env, kind) {
  const token = randomHex(32);
  await run(env, 'DELETE FROM links WHERE expires_at <= ?1', now());
  await run(env, 'INSERT INTO links (token_hash, kind, expires_at) VALUES (?1, ?2, ?3)', await sha256(token), kind, now() + LINK_LIFE[kind]);
  return token;
}
export const linkWorks = async (env, kind, token) => !!(await one(env, 'SELECT 1 AS ok FROM links WHERE token_hash = ?1 AND kind = ?2 AND expires_at > ?3', await sha256(token), kind, now()));
// True once: the row is removed by the same statement that finds it.
export const takeLink = async (env, kind, token) => !!(await one(env, 'DELETE FROM links WHERE token_hash = ?1 AND kind = ?2 AND expires_at > ?3 RETURNING kind', await sha256(token), kind, now()));
export const clearLinks = (env) => run(env, 'DELETE FROM links');

const COOKIE = '__Host-dolled';
const LIFE = 30 * 86400000;
export async function startSession(env) {
  const token = randomHex(32), csrf = randomHex(16);
  await run(env, 'DELETE FROM sessions WHERE expires_at < ?1', now());
  await run(env, 'INSERT INTO sessions (token_hash, csrf, expires_at) VALUES (?1, ?2, ?3)', await sha256(token), csrf, now() + LIFE);
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${LIFE / 1000}`;
}
export async function getSession(env, req) {
  const token = cookies(req)[COOKIE];
  if (!token) return null;
  return one(env, 'SELECT token_hash, csrf FROM sessions WHERE token_hash = ?1 AND expires_at > ?2', await sha256(token), now());
}
export async function endSession(env, session) {
  await run(env, 'DELETE FROM sessions WHERE token_hash = ?1', session.token_hash);
  return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export function sameOrigin(req) {
  const origin = req.headers.get('origin');
  return !origin || origin === new URL(req.url).origin;
}

// Keys Jordan pastes: AES-GCM with a Worker secret, the key name bound in as additional data.
async function aesKey(env) {
  if (!env.ENCRYPTION_KEY) throw new Error('ENCRYPTION_KEY is not set');
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(env.ENCRYPTION_KEY));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function saveSecret(env, name, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(name) }, await aesKey(env), enc.encode(value));
  const hint = value.length > 12 ? '…' + value.slice(-4) : 'saved';
  await run(env, 'INSERT INTO secrets (name, iv, ciphertext, hint, updated_at) VALUES (?1,?2,?3,?4,?5) ON CONFLICT(name) DO UPDATE SET iv=?2, ciphertext=?3, hint=?4, updated_at=?5',
    name, hex(iv), hex(ct), hint, now());
}
// Returns '' when nothing is saved; throws when something is saved but cannot be read.
export async function readSecret(env, name) {
  const row = await one(env, 'SELECT iv, ciphertext FROM secrets WHERE name = ?1', name);
  if (!row) return '';
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(row.iv), additionalData: enc.encode(name) }, await aesKey(env), unhex(row.ciphertext));
  return new TextDecoder().decode(pt);
}
export const secretHint = async (env, name) => (await one(env, 'SELECT hint FROM secrets WHERE name = ?1', name))?.hint || '';
export const forgetSecret = (env, name) => run(env, 'DELETE FROM secrets WHERE name = ?1', name);
