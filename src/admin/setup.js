// More, Start here, Settings and Connections.
import { html, raw, setSetting, clip } from '../lib/core.js';
import { MORE, hidden } from '../pages/layout.js';
import { saveSecret, readSecret, secretHint, forgetSecret, setPasscode, checkPasscode, startSession, allow } from '../lib/security.js';
import { stripeCall, keyMode } from '../lib/stripe.js';
import { claude } from '../lib/ai.js';
import { sendEmail } from '../lib/email.js';
import { view, go, post, field, setupSteps, saveImage } from './common.js';

const MIN_PASSCODE = 6;
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const FROM = /^([^<>]*<[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>|[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)$/;
export const EVENTS = ['checkout.session.completed', 'checkout.session.async_payment_succeeded'];

function more(ctx) {
  return view(ctx, { title: 'More', active: '/admin/more', body: html`<h1>More</h1>
${MORE.map(([href, label, hint]) => html`<a class="card" href="${href}"><b>${label}</b><br><span class="muted">${hint}</span></a>`)}
${post(ctx, '/admin/logout', 'Lock my shop', { quiet: true, full: true })}` });
}

const stepCard = (ctx, s, n, next) => html`<details class="card"${next ? raw(' open') : ''}>
<summary>${s.done ? html`<span class="pill">Done</span>` : html`<span class="pill pink">${n}</span>`} ${s.title}</summary>
<p>${s.why}</p>
${s.how ? html`<ol>${s.how.map((h) => html`<li>${h}</li>`)}</ol>` : ''}
${s.links ? html`<p>${s.links.map(([href, label]) => html`<a class="btn quiet" href="${href}" target="_blank" rel="noopener">${label}</a> `)}</p>` : ''}
${s.to ? html`<p><a class="btn" href="${s.to[0]}">${s.to[1]}</a></p>` : ''}
${s.manual ? post(ctx, '/admin/start/mark', s.done ? 'Not done yet' : 'I did this', { fields: { step: s.id, done: s.done ? '' : '1' }, quiet: s.done }) : ''}
</details>`;

async function start(ctx) {
  const steps = await setupSteps(ctx);
  const need = steps.filter((s) => !s.optional);
  const done = need.filter((s) => s.done).length;
  const next = need.find((s) => !s.done);
  return view(ctx, { title: 'Start here', active: '/admin/start', body: html`<h1>Start here</h1>
<p><b>${done} of ${need.length}</b> steps done. Do them in order.</p>
<progress value="${done}" max="${need.length}">${done} of ${need.length}</progress>
${next ? '' : html`<p class="card">You did every step. Your shop is ready.</p>`}
${steps.map((s, i) => stepCard(ctx, s, i + 1, s.id === next?.id))}` });
}

async function settingsPage(ctx, { flash, bad, status, values } = {}) {
  const s = { ...ctx.settings, ...values };
  return view(ctx, { title: 'Settings', active: '/admin/settings', flash, bad, status, body: html`<h1>Settings</h1>
<form method="post" action="/admin/settings/save" enctype="multipart/form-data">${hidden(ctx.session.csrf)}
<label for="store_name">Shop name</label><input id="store_name" name="store_name" value="${s.store_name}" maxlength="40" required>
<label for="owner_name">Your first name</label><input id="owner_name" name="owner_name" value="${s.owner_name}" maxlength="40" required>
<label for="contact_email">Shop email</label><input id="contact_email" name="contact_email" type="email" value="${s.contact_email}" maxlength="120">
<p class="hint">Buyers see this. Make a new email just for your shop.</p>
<label for="business_address">Mailing address</label><textarea id="business_address" name="business_address" rows="3" maxlength="200">${s.business_address}</textarea>
<p class="hint">Buyers see this too. Use a P.O. box if you do not want to show your home.</p>
<label for="business_state">State you live in</label><input id="business_state" name="business_state" value="${s.business_state}" maxlength="30">
<label for="shipping">Shipping price, in dollars</label><input id="shipping" name="shipping" inputmode="decimal" value="${(Number(s.shipping_cents) / 100).toFixed(2)}">
<label for="free">Free shipping when an order is over</label><input id="free" name="free" inputmode="decimal" value="${(Number(s.free_shipping_over_cents) / 100).toFixed(2)}">
<p class="hint">Put 0 for no free shipping.</p>
<label for="photo">Your photo</label><input id="photo" name="photo" type="file" accept="image/jpeg,image/png,image/webp">
<p class="hint">Shows on your shop. A photo of you helps people trust it.</p>
<p><button class="full">Save</button></p></form>
<details class="card"><summary>Change my passcode</summary>
<form method="post" action="/admin/settings/passcode">${hidden(ctx.session.csrf)}
<label for="old">Passcode now</label><input id="old" name="old" type="password" autocomplete="current-password" required>
<label for="new">New passcode</label><input id="new" name="new" type="password" autocomplete="new-password" minlength="${MIN_PASSCODE}" required>
<label for="again">New passcode again</label><input id="again" name="again" type="password" autocomplete="new-password" minlength="${MIN_PASSCODE}" required>
<p><button>Change it</button></p></form></details>` });
}

// Dollars as she types them, to cents. null means it is not a price.
export function cents(text) {
  const t = String(text ?? '').replace(/[$,\s]/g, '');
  if (!/^(\d{1,5}(\.\d{0,2})?|\.\d{1,2})$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

async function saveSettings(ctx) {
  const f = (k, n) => clip(ctx.form.get(k), n);
  const values = {
    store_name: f('store_name', 40), owner_name: f('owner_name', 40), contact_email: f('contact_email', 120),
    business_address: f('business_address', 200), business_state: f('business_state', 30),
  };
  const shipping = cents(ctx.form.get('shipping'));
  const free = cents(ctx.form.get('free'));
  const fail = (why) => settingsPage(ctx, { flash: why, bad: true, status: 400, values });
  if (!values.store_name || !values.owner_name) return fail('Your shop name and first name cannot be empty.');
  if (values.contact_email && !EMAIL.test(values.contact_email)) return fail('That email does not look right.');
  if (shipping === null || free === null) return fail('Write prices as numbers, like 5.95.');
  const photo = await saveImage(ctx.env, ctx.form.get('photo'));
  if (!photo.ok) return fail(photo.why);
  if (photo.key) values.owner_photo = photo.key;
  Object.assign(values, { shipping_cents: shipping, free_shipping_over_cents: free });
  for (const [k, v] of Object.entries(values)) await setSetting(ctx.env, k, v);
  return go('/admin/settings', 'saved');
}

async function changePasscode(ctx) {
  const { env, form, session } = ctx;
  const fail = (why, status = 400) => settingsPage(ctx, { flash: why, bad: true, status });
  if (!(await allow(env, 'door:change', 5))) return fail('Too many tries. Wait 15 minutes, then try again.', 429);
  if (!(await checkPasscode(env, String(form.get('old') || '')))) return fail('Your passcode now is not right.', 403);
  const next = String(form.get('new') || '');
  if (next.length < MIN_PASSCODE) return fail(`Use at least ${MIN_PASSCODE} letters or numbers.`);
  if (next !== String(form.get('again') || '')) return fail('The two new ones did not match.');
  await setPasscode(env, next);
  // Every phone that was signed in is signed out, except this one.
  await env.DB.prepare('DELETE FROM sessions').run();
  const cookie = await startSession(env);
  const res = go('/admin/settings', 'passcode');
  res.headers.append('set-cookie', cookie);
  return res;
}

const saved = (hint) => (hint ? html`<p><span class="pill">Saved</span> <span class="muted">${hint === 'saved' ? '' : `ends in ${hint}`}</span></p>` : html`<p><span class="tag">Not set up yet</span></p>`);
const keyForm = (ctx, name, inputs) => html`<form method="post" action="/admin/connections/save">${hidden(ctx.session.csrf)}<input type="hidden" name="what" value="${name}">${inputs}
<p><button>Save</button></p></form>`;
const testAndForget = (ctx, name) => html`<p class="row">${post(ctx, '/admin/connections/test', 'Test', { fields: { what: name }, quiet: true })}
${post(ctx, '/admin/connections/forget', 'Remove', { fields: { what: name }, link: true })}</p>`;
const secretInput = (id, label) => html`<label for="${id}">${label}</label><input id="${id}" name="${id}" type="password" autocomplete="off" spellcheck="false">`;

async function connections(ctx, { flash, bad, status } = {}) {
  const [stripe, hook, resend, from, key] = await Promise.all(['stripe_secret', 'stripe_webhook', 'resend_key', 'email_from', 'claude_key'].map((n) => secretHint(ctx.env, n)));
  const practice = !stripe && ctx.env.STRIPE_SECRET_KEY;
  return view(ctx, { title: 'Connections', active: '/admin/connections', flash, bad, status, body: html`<h1>Connections</h1>
<p>Each key is like a password. We lock it up and never show it again.</p>
<section class="card" id="stripe"><h2>Stripe, so you get paid</h2>${saved(stripe)}
${practice ? html`<p class="hint">Your shop is using a practice key now. No real money moves. Paste your own to get paid.</p>` : ''}
<p><a href="https://dashboard.stripe.com/test/apikeys" target="_blank" rel="noopener">Open the Stripe keys page</a></p>
${keyForm(ctx, 'stripe', secretInput('stripe_secret', 'Secret key (starts with sk_)'))}
${stripe || practice ? testAndForget(ctx, 'stripe') : ''}
<p class="hint">We also set up the order link with Stripe for you. ${hook || ctx.env.STRIPE_WEBHOOK_SECRET ? 'It is on.' : 'It is off.'}</p>
<details><summary>Set up the order link by hand</summary>
<p>Only do this if the line above says it is off.</p>
<p>Web address to paste in Stripe: <span id="hookurl">${ctx.origin}/stripe/webhook</span></p>
${keyForm(ctx, 'webhook', secretInput('stripe_webhook', 'Signing secret (starts with whsec_)'))}</details></section>
<section class="card" id="claude"><h2>Claude, for better writing (you can skip this)</h2>${saved(key)}
<p class="hint">A free helper writes for you now. Claude charges a small amount each time, so set a spending limit first.</p>
<p><a href="https://platform.claude.com/settings/keys" target="_blank" rel="noopener">Get a Claude key</a></p>
${keyForm(ctx, 'claude', secretInput('claude_key', 'Claude key (starts with sk-ant-)'))}
${key ? testAndForget(ctx, 'claude') : ''}</section>
<section class="card" id="email"><h2>Automatic emails (you can skip this)</h2>${saved(resend && from ? resend : '')}
<p class="hint">Without this, you send each email from your own phone. To use it you need a web address you own.</p>
<p><a href="https://resend.com/signup" target="_blank" rel="noopener">Make a Resend account</a></p>
${keyForm(ctx, 'email', html`${secretInput('resend_key', 'Resend key (starts with re_)')}
<label for="email_from">Send from (an email at your web address)</label><input id="email_from" name="email_from" autocomplete="off" placeholder="DOLLED <hello@yourname.com>">`)}
${resend && from ? testAndForget(ctx, 'email') : ''}</section>` });
}

const bad = (ctx, why, status = 400) => connections(ctx, { flash: why, bad: true, status });

// Stripe can create the order link itself, so she never has to copy a second secret.
// A link this shop made before (same address) is removed first, or Stripe would call twice.
export async function makeWebhook(env, key, origin) {
  const url = `${origin}/stripe/webhook`;
  if (!url.startsWith('https://')) return false;
  const list = await stripeCall(env, 'GET', '/webhook_endpoints?limit=100', null, { key });
  if (!list.ok) return false;
  const body = { url, enabled_events: Object.fromEntries(EVENTS.map((e, i) => [i, e])) };
  const made = await stripeCall(env, 'POST', '/webhook_endpoints', body, { key });
  if (!made.ok || !made.data?.secret) return false;
  await saveSecret(env, 'stripe_webhook', made.data.secret);
  for (const old of list.data.data || []) {
    if (old.url === url && old.id !== made.data.id) await stripeCall(env, 'DELETE', `/webhook_endpoints/${encodeURIComponent(old.id)}`, null, { key });
  }
  return true;
}

async function saveKeys(ctx) {
  const { env, form, origin } = ctx;
  const what = String(form.get('what') || '');
  const v = (k) => clip(form.get(k), 300);
  if (what === 'stripe') {
    const key = v('stripe_secret');
    if (/^pk_/.test(key)) return bad(ctx, 'That is the public key. Copy the one called "Secret key". It starts with sk_.');
    if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]{8,}$/.test(key)) return bad(ctx, 'That does not look like a Stripe secret key. It starts with sk_.');
    const check = await stripeCall(env, 'GET', '/balance', null, { key });
    if (!check.ok) return bad(ctx, `Stripe did not take that key. ${check.error}`);
    await saveSecret(env, 'stripe_secret', key);
    // The old signing secret belongs to the old account or mode.
    await forgetSecret(env, 'stripe_webhook');
    const linked = await makeWebhook(env, key, origin);
    const money = keyMode(key) === 'live' ? 'Real money is now on.' : 'This is a test key, so no real money moves.';
    return connections(ctx, { flash: `Stripe is connected. ${money} ${linked ? 'The order link is set up too.' : 'Set up the order link by hand, below.'}`, bad: !linked });
  }
  if (what === 'webhook') {
    const secret = v('stripe_webhook');
    if (!/^whsec_[A-Za-z0-9]{8,}$/.test(secret)) return bad(ctx, 'That does not look like a signing secret. It starts with whsec_.');
    await saveSecret(env, 'stripe_webhook', secret);
    return go('/admin/connections', 'saved');
  }
  if (what === 'claude') {
    const key = v('claude_key');
    if (!/^sk-ant-[A-Za-z0-9_-]{8,}$/.test(key)) return bad(ctx, 'That does not look like a Claude key. It starts with sk-ant-.');
    await saveSecret(env, 'claude_key', key);
    return go('/admin/connections', 'connected');
  }
  if (what === 'email') {
    const key = v('resend_key');
    const from = v('email_from');
    if (!/^re_[A-Za-z0-9_]{8,}$/.test(key)) return bad(ctx, 'That does not look like a Resend key. It starts with re_.');
    if (!FROM.test(from)) return bad(ctx, 'Write the "send from" email like hello@yourname.com.');
    await saveSecret(env, 'resend_key', key);
    await saveSecret(env, 'email_from', from);
    return go('/admin/connections', 'connected');
  }
  return bad(ctx, 'Pick something to save.');
}

async function testKey(ctx) {
  const { env, form, settings } = ctx;
  if (!(await allow(env, 'test-key', 10))) return bad(ctx, 'Too many tests. Wait 15 minutes.', 429);
  const what = String(form.get('what') || '');
  const good = (flash) => connections(ctx, { flash });
  try {
    if (what === 'stripe') {
      const r = await stripeCall(env, 'GET', '/balance');
      return r.ok ? good(`Stripe works. ${r.data.livemode ? 'Real money is on.' : 'This is test mode.'}`) : bad(ctx, `Stripe did not work. ${r.error}`);
    }
    if (what === 'claude') {
      const key = await readSecret(env, 'claude_key');
      if (!key) return bad(ctx, 'Save your Claude key first.');
      const r = await claude(key, { system: 'Answer with one word.', prompt: 'Say ready.', maxTokens: 200 });
      return r.ok ? good('Claude works.') : bad(ctx, `Claude did not work. ${r.why}`);
    }
    if (what === 'email') {
      if (!settings.contact_email) return bad(ctx, 'Add your shop email under Settings first. The test goes there.');
      const r = await sendEmail(env, { to: settings.contact_email, subject: 'TEST from your shop', body: 'This is a TEST. Your shop can send email.', kind: 'test' });
      return r.sent ? good(`Sent. Look in ${settings.contact_email}.`) : bad(ctx, `It did not send. ${r.why}`);
    }
  } catch {
    return bad(ctx, 'That did not work. Paste the key again and save.');
  }
  return bad(ctx, 'Pick something to test.');
}

async function forget(ctx) {
  const names = { stripe: ['stripe_secret', 'stripe_webhook'], webhook: ['stripe_webhook'], claude: ['claude_key'], email: ['resend_key', 'email_from'] };
  for (const n of names[ctx.form.get('what')] || []) await forgetSecret(ctx.env, n);
  return go('/admin/connections', 'forgot');
}

export async function setupRoutes(ctx) {
  const [page, action] = ctx.seg;
  const posting = ctx.req.method === 'POST';
  if (page === 'more' && !action) return more(ctx);
  if (page === 'start') {
    if (posting && action === 'mark' && ctx.form.get('step') === 'box') {
      await setSetting(ctx.env, 'step_box', ctx.form.get('done') ? '1' : '');
      return go('/admin/start', ctx.form.get('done') ? 'done' : 'saved');
    }
    return action ? null : start(ctx);
  }
  if (page === 'settings') {
    if (posting && action === 'save') return saveSettings(ctx);
    if (posting && action === 'passcode') return changePasscode(ctx);
    return action ? null : settingsPage(ctx);
  }
  if (page === 'connections') {
    if (posting && action === 'save') return saveKeys(ctx);
    if (posting && action === 'test') return testKey(ctx);
    if (posting && action === 'forget') return forget(ctx);
    return action ? null : connections(ctx);
  }
  return null;
}
