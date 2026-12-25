// More, Set up, Settings and Connections.
import { html, raw, setSetting, clip } from '../lib/core.js';
import { MORE, hidden } from '../pages/layout.js';
import { saveSecret, readSecret, secretHint, forgetSecret, setPasscode, checkPasscode, startSession, allow, clearLinks } from '../lib/security.js';
import { MIN_PASSCODE, EMAIL } from './door.js';
import { accounts, saveStep, testStep, forgetStep, dropWebhook, hookOn, step, CHECKED } from '../lib/providers.js';
import { view, go, post, setupSteps, saveImage, moneyBadge } from './common.js';
import { emailReady } from '../lib/email.js';

const TOO_MANY = 'Too many tests. Wait 15 minutes.';

function more(ctx) {
  return view(ctx, { title: 'More', active: '/admin/more', body: html`<h1>More</h1>
${MORE.map(([href, label, hint]) => html`<a class="card" href="${href}"><b>${label}</b><br><span class="muted">${hint}</span></a>`)}
${post(ctx, '/admin/logout', 'Lock my shop', { quiet: true, full: true })}` });
}

const stepCard = (ctx, s, n, next) => html`<details class="card"${next ? raw(' open') : ''}>
<summary>${s.done ? html`<span class="pill">Done</span>` : html`<span class="pill pink">${n}</span>`} ${s.title}</summary>
<p>${s.why}</p>
${s.how ? html`<ol>${s.how.map((h) => html`<li>${h}</li>`)}</ol>` : ''}
${s.links ? html`<p class="row">${s.links.map(([href, label]) => html`<a class="btn quiet" href="${href}" target="_blank" rel="noopener">${label}</a> `)}</p>` : ''}
${s.to ? html`<p><a class="btn" href="${s.to[0]}">${s.to[1]}</a></p>` : ''}
${s.manual ? post(ctx, '/admin/start/mark', s.done ? 'Not done yet' : 'I did this', { fields: { step: s.id, done: s.done ? '' : '1' }, quiet: s.done }) : ''}
</details>`;

// The same five steps as the welcome email, with the links that do them.
const GUIDE = [
  ['Make your passcode', 'You did this one. Keep your email right in Settings. It is where a new passcode link goes.', '/admin/settings', 'Open Settings'],
  ['Connect your own Stripe', 'Stripe takes the card payments. Make your own Stripe account, copy your secret key and paste it into your shop. Until you do this, no one can be charged. When your shop says "Live: real money goes to your Stripe", you are on.', '/admin/start?open=stripe', 'Connect Stripe'],
  ['Add your shop email and mailing address', 'Buyers need a way to reach you. Both show on your Contact page.', '/admin/settings', 'Add them'],
  ['Publish your first product', 'The kits on your shop now are samples. Find one in Research and make it yours.', '/admin/research', 'Find a product'],
  ['Order one box, then tell 3 friends', 'Order one box for yourself and check it. Then text 3 friends your link.', '/admin/friends', 'Write the texts'],
];

async function guide(ctx) {
  const canMail = await emailReady(ctx.env).catch(() => null);
  return view(ctx, { title: 'Set up guide', active: '/admin/guide', body: html`<h1>Set up guide</h1>
<p>${moneyBadge(ctx)}</p>
<p>Do these 5 steps in order. You can stop and come back any time.</p>
${GUIDE.map(([title, why, href, label], i) => html`<section class="card"><h2><span class="pill pink">${i + 1}</span> ${title}</h2>
<p>${why}</p><p><a class="btn quiet" href="${href}">${label}</a></p></section>`)}
<h2>Good to know</h2>
<section class="card">
<p>Stripe keeps 2.9% plus 30 cents of each US card sale. Stripe has no monthly fee.</p>
<p>Your first payout usually takes 7 to 14 days. Add your bank in <a href="https://dashboard.stripe.com/settings/money-management" target="_blank" rel="noopener">your Stripe payout settings</a>.</p>
<p>Your Stripe secret key is yours alone. Paste it only into your own shop. Never email or text it to anyone.</p>
${canMail ? html`<p data-reset="on">Forgot your passcode? Tap "Forgot passcode?" on the sign in page. A link comes to your email.</p>`
    : html`<p data-reset="off">Forgot your passcode? This shop cannot send that email yet. It starts working after Resend and your own web address are connected. Until then, reply to your welcome email and ask for a new link.</p>`}
</section>` });
}

const tried = (result) => (result ? html`<p class="flash${result.ok ? '' : ' bad'}" role="status">${result.say}</p>` : '');
const actions = (ctx, id) => html`<div class="row">${post(ctx, `/admin/connections/test#${id}`, 'Test again', { fields: { what: id }, quiet: true })}
${post(ctx, '/admin/connections/forget', 'Remove', { fields: { what: id }, link: true })}</div>`;

// One box she types in. A saved secret is never put back on the page, only its last few letters.
async function box(ctx, f, hint) {
  let now = '';
  if (f.kind === 'text') { try { now = await readSecret(ctx.env, f.name); } catch { now = ''; } }
  const kept = hint ? html` <span class="muted">${hint === 'saved' || f.kind === 'text' ? 'Saved.' : `Saved. Ends in ${hint}.`}</span>` : '';
  return html`<label for="${f.name}">${f.label}${kept}</label>
<input id="${f.name}" name="${f.name}" autocomplete="off" spellcheck="false" autocapitalize="off"${f.kind === 'secret' ? raw(' type="password"') : html` type="text" value="${now}"`}${f.placeholder ? html` placeholder="${f.placeholder}"` : ''}>`;
}

// Stripe tells the shop about each paid order. We set that up; this is the way to do it by hand.
function orderLink(ctx, on, keySaved) {
  const off = keySaved ? 'It is not set up yet. Set it up by hand below.' : 'It turns on when you save your key.';
  return html`<p class="hint">The order link tells your shop when someone pays. ${on ? 'It is on. We set it up with Stripe for you.' : off}</p>
<details><summary>Set up the order link by hand</summary>
<p>Only do this if you saved your key and the line above does not say it is on.</p>
<p><a href="https://dashboard.stripe.com/webhooks" target="_blank" rel="noopener">Open the Stripe page for this</a></p>
<p>Add this web address: <span id="hookurl">${ctx.origin}/stripe/webhook</span></p>
<p>Pick "checkout.session.completed" and "checkout.session.async_payment_succeeded". Then copy the "Signing secret".</p>
<form method="post" action="/admin/connections/save#stripe">${hidden(ctx.session.csrf)}<input type="hidden" name="what" value="webhook">
<label for="stripe_webhook">Signing secret (starts with whsec_)</label><input id="stripe_webhook" name="stripe_webhook" type="password" autocomplete="off" spellcheck="false">
<p><button class="quiet">Save</button></p></form></details>`;
}

async function accountCard(ctx, s, n, { open, result }, extra) {
  const boxes = await Promise.all(s.fields.map((f, i) => box(ctx, f, s.hints[i])));
  return html`<details class="card" id="${s.id}"${open ? raw(' open') : ''}>
<summary>${s.done ? html`<span class="pill good">Connected</span>` : html`<span class="pill pink">${n}</span>`} ${s.title}</summary>
${tried(result)}
${s.optional ? html`<p><span class="tag">You can skip this</span></p>` : ''}
<p>${s.why}</p>
<p><b>Cost:</b> ${s.cost} <span class="muted">(checked ${CHECKED})</span></p>
<p class="row">${s.links.map(([href, label]) => html`<a class="btn quiet" href="${href}" target="_blank" rel="noopener">${label}</a> `)}</p>
<ol>${s.how.map((h) => html`<li>${h}</li>`)}</ol>
<p><b>You will see:</b> ${s.see}</p>
${s.note ? html`<p class="hint">${s.note}</p>` : ''}
<form method="post" action="/admin/connections/save#${s.id}">${hidden(ctx.session.csrf)}<input type="hidden" name="what" value="${s.id}">
${boxes}
<p><button>Save and test</button></p></form>
${s.saved ? actions(ctx, s.id) : ''}
${extra || ''}
</details>`;
}

// The Set up page: what her shop needs, then one card for each account, in order.
async function start(ctx, { open, result, flash, bad, status } = {}) {
  const steps = await setupSteps(ctx);
  const need = steps.filter((s) => !s.optional);
  const done = need.filter((s) => s.done).length;
  const next = need.find((s) => !s.done);
  const list = await accounts(ctx.env);
  const connected = list.filter((a) => a.done).length;
  const nextAccount = list.find((a) => !a.optional && !a.done);
  const openId = open || ctx.url.searchParams.get('open') || nextAccount?.id;
  const stripeExtra = async (s) => {
    const practice = !s.hints[0] && ctx.env.STRIPE_SECRET_KEY;
    return html`<p>${moneyBadge(ctx)}</p>
${practice ? html`<p class="hint">Your shop is using a practice key now. No real money moves. Paste your own to get paid.</p>` : ''}
${orderLink(ctx, await hookOn(ctx.env), !!s.hints[0])}`;
  };
  const cards = [];
  for (const [i, s] of list.entries()) {
    cards.push(await accountCard(ctx, s, i + 1, { open: s.id === openId, result: s.id === open ? result : null }, s.id === 'stripe' ? await stripeExtra(s) : ''));
  }
  return view(ctx, { title: 'Set up', active: '/admin/start', bad, status: status ?? (result && !result.ok ? 400 : 200), flash: result ? '' : flash, body: html`<h1>Set up</h1>
${next || nextAccount ? html`<p>Do these in order. You can stop and come back.</p>` : html`<p class="card">You did every step you need. Your shop is ready.</p>`}
<h2>Your shop</h2>
<p><b>${done} of ${need.length}</b> steps done.</p>
<progress value="${done}" max="${need.length}">${done} of ${need.length}</progress>
${steps.map((s, i) => stepCard(ctx, s, i + 1, s.id === next?.id))}
<h2>Your accounts</h2>
<p><b>${connected} of ${list.length}</b> connected.</p>
<progress value="${connected}" max="${list.length}">${connected} of ${list.length}</progress>
<p class="hint">Each key is like a password just for your shop. We lock up each key and never show it again. We never ask you for a bank password or card number.</p>
${cards}` });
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
<p><button>Change it</button></p></form></details>
<details class="card"><summary>Change my sign-in email</summary>
<p class="hint">A new passcode link goes here if you forget yours. Buyers never see it.</p>
<form method="post" action="/admin/settings/email">${hidden(ctx.session.csrf)}
<label for="owner_email">My email</label><input id="owner_email" name="owner_email" type="email" autocomplete="email" value="${s.owner_email}" maxlength="120" required>
<label for="passcode">Passcode now</label><input id="passcode" name="passcode" type="password" autocomplete="current-password" required>
<p><button>Save my email</button></p></form></details>` });
}

// Who can get a reset link is as important as the passcode, so it asks for it.
async function changeEmail(ctx) {
  const { env, form } = ctx;
  const fail = (why, status = 400) => settingsPage(ctx, { flash: why, bad: true, status });
  if (!(await allow(env, 'door:change', 5))) return fail('Too many tries. Wait 15 minutes, then try again.', 429);
  if (!(await checkPasscode(env, String(form.get('passcode') || '')))) return fail('Your passcode now is not right.', 403);
  const email = clip(form.get('owner_email'), 120);
  if (!EMAIL.test(email)) return fail('That email does not look right.');
  await setSetting(env, 'owner_email', email);
  await clearLinks(env);
  return go('/admin/settings', 'saved');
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
  await clearLinks(env);
  // Every phone that was signed in is signed out, except this one.
  await env.DB.prepare('DELETE FROM sessions').run();
  const cookie = await startSession(env);
  const res = go('/admin/settings', 'passcode');
  res.headers.append('set-cookie', cookie);
  return res;
}

async function connections(ctx) {
  const list = await accounts(ctx.env);
  return view(ctx, { title: 'Connections', active: '/admin/connections', body: html`<h1>Connections</h1>
<p>This shows what your shop is linked to. Open Set up to link more.</p>
<p><a href="/admin/guide">Read the Set up guide</a></p>
${list.map((a) => html`<section class="card"><h2>${a.title}</h2>
<p>${a.done ? html`<span class="pill good">Connected</span>` : html`<span class="tag">Not connected yet</span>`}</p>
${a.id === 'stripe' ? html`<p>${moneyBadge(ctx)}</p>` : ''}
<p><a class="btn quiet" href="/admin/start?open=${a.id}#${a.id}">Set up</a></p>
${a.saved ? actions(ctx, a.id) : ''}</section>`)}` });
}

async function saveKeys(ctx) {
  const { env, form } = ctx;
  const what = String(form.get('what') || '');
  if (!(await allow(env, 'test-key', 30))) return start(ctx, { flash: TOO_MANY, bad: true, status: 429 });
  if (what === 'webhook') {
    const secret = clip(form.get('stripe_webhook'), 300);
    if (!/^whsec_[A-Za-z0-9]{8,}$/.test(secret)) return start(ctx, { open: 'stripe', result: { ok: false, say: 'That does not look like a signing secret. It starts with whsec_.' } });
    await saveSecret(env, 'stripe_webhook', secret);
    // Her own link now, so ours is no longer the one in use: removing Stripe will ask her to delete it.
    await setSetting(env, 'stripe_webhook_id', '');
    return go('/admin/start?open=stripe', 'saved');
  }
  const s = step(what);
  if (!s) return start(ctx, { flash: 'Pick something to save.', bad: true, status: 400 });
  const typed = Object.fromEntries(s.fields.map((f) => [f.name, clip(form.get(f.name), 300)]));
  let result;
  try {
    result = await saveStep(env, s, typed, ctx);
  } catch {
    result = { ok: false, say: 'That did not work. Paste it again and press Save and test.' };
  }
  return start(ctx, { open: s.id, result });
}

async function testKey(ctx) {
  const { env, form } = ctx;
  if (!(await allow(env, 'test-key', 30))) return start(ctx, { flash: TOO_MANY, bad: true, status: 429 });
  const s = step(String(form.get('what') || ''));
  if (!s) return start(ctx, { flash: 'Pick something to test.', bad: true, status: 400 });
  return start(ctx, { open: s.id, result: await testStep(env, s, ctx) });
}

async function forget(ctx) {
  const what = String(ctx.form.get('what') || '');
  const s = step(what);
  let linkLeft = false;
  if (what === 'webhook') {
    linkLeft = !(await dropWebhook(ctx.env));
    await forgetSecret(ctx.env, 'stripe_webhook');
  } else if (s) ({ linkLeft = false } = (await forgetStep(ctx.env, s)) || {});
  return go(s ? `/admin/start?open=${s.id}` : '/admin/start', linkLeft ? 'linkleft' : 'forgot');
}

export async function setupRoutes(ctx) {
  const [page, action] = ctx.seg;
  const posting = ctx.req.method === 'POST';
  if (page === 'more' && !action) return more(ctx);
  if (page === 'guide' && !action) return guide(ctx);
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
    if (posting && action === 'email') return changeEmail(ctx);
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
