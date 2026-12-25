// The admin door and Home. Every screen behind it needs her passcode.
import { html, page, redirect, settings as loadSettings, getSetting, setSetting, all, now, DAY } from '../lib/core.js';
import { hasPasscode, setPasscode, checkPasscode, allow, clientIp, startSession, getSession, endSession, sameOrigin, safeEqual } from '../lib/security.js';
import { doorPage, hidden } from '../pages/layout.js';
import { usd, profit } from '../lib/money.js';
import { paidOrders, missedNewDate } from '../lib/orders.js';
import { accounts } from '../lib/providers.js';
import { view, go, modeOf, counted, dayKey, needsHer, setupSteps, weekAgo } from './common.js';
import { shopRoutes } from './shop.js';
import { talkRoutes } from './talk.js';
import { setupRoutes } from './setup.js';
import { tiktokRoutes } from './tiktok.js';
import { dropRoutes } from './drop.js';
import { adsRoutes, adResults, resultLines } from './ads.js';

const MIN_PASSCODE = 6;

const setupDoor = (settings, { error = '', status = 200 } = {}) => doorPage({ settings, title: 'First time', status, body: html`
<h1>Welcome, ${settings.owner_name}</h1>
<p>Make a passcode. You will use it to open your shop's back room.</p>
${error ? html`<p class="flash bad" role="alert">${error}</p>` : ''}
<form method="post" action="/admin/setup">
<label for="start">Start code <small>You got this with your shop link.</small></label>
<input id="start" name="start" type="password" autocomplete="off" required>
<label for="passcode">Your new passcode <small>At least ${MIN_PASSCODE} letters or numbers.</small></label>
<input id="passcode" name="passcode" type="password" autocomplete="new-password" minlength="${MIN_PASSCODE}" required>
<label for="again">Type it again</label>
<input id="again" name="again" type="password" autocomplete="new-password" minlength="${MIN_PASSCODE}" required>
<p><button class="full">Make my passcode</button></p></form>` });

const loginDoor = (settings, { error = '', status = 200 } = {}) => doorPage({ settings, title: 'Sign in', status, body: html`
<h1>Hi again</h1>
${error ? html`<p class="flash bad" role="alert">${error}</p>` : ''}
<form method="post" action="/admin/login">
<label for="passcode">Your passcode</label>
<input id="passcode" name="passcode" type="password" autocomplete="current-password" required>
<p><button class="full">Open my shop</button></p></form>
<p class="hint">Forgot it? Ask the person who set up your shop to reset it.</p>` });

// Five tries in 15 minutes from one place, and a ceiling for everyone together.
const mayTry = async (env, req) => (await allow(env, `door:${clientIp(req)}`, 5)) && (await allow(env, 'door:all', 60));
const TOO_MANY = 'Too many tries. Wait 15 minutes, then try again.';

async function door(req, env, path, settings) {
  const made = await hasPasscode(env);
  const posting = req.method === 'POST';
  if (posting && !sameOrigin(req)) return new Response('Refused', { status: 403 });

  if (!made) {
    if (!env.FIRST_PASSCODE) return doorPage({ settings, title: 'Not ready', status: 503, body: html`<h1>Not ready yet</h1><p>The start code is missing. Ask the person who set up your shop.</p>` });
    if (!posting || path !== '/admin/setup') return path === '/admin/setup' ? setupDoor(settings) : redirect('/admin/setup');
    if (!(await mayTry(env, req))) return setupDoor(settings, { error: TOO_MANY, status: 429 });
    const form = await req.formData();
    const passcode = String(form.get('passcode') || '');
    if (!safeEqual(String(form.get('start') || '').trim(), String(env.FIRST_PASSCODE))) return setupDoor(settings, { error: 'That start code is not right.', status: 403 });
    if (passcode.length < MIN_PASSCODE) return setupDoor(settings, { error: `Use at least ${MIN_PASSCODE} letters or numbers.`, status: 400 });
    if (passcode !== String(form.get('again') || '')) return setupDoor(settings, { error: 'The two did not match. Try again.', status: 400 });
    await setPasscode(env, passcode);
    return redirect('/admin/start?m=welcome', [await startSession(env)]);
  }

  if (path === '/admin/login' && posting) {
    if (!(await mayTry(env, req))) return loginDoor(settings, { error: TOO_MANY, status: 429 });
    const form = await req.formData();
    if (!(await checkPasscode(env, String(form.get('passcode') || '')))) return loginDoor(settings, { error: 'That passcode is not right.', status: 403 });
    return redirect('/admin', [await startSession(env)]);
  }
  if (path === '/admin/login') return loginDoor(settings);
  return redirect('/admin/login');
}

const sparkline = (values) => {
  const top = Math.max(1, ...values.map(Math.abs));
  const low = Math.min(0, ...values);
  const span = top - low || 1;
  const points = values.map((v, i) => `${((i / (values.length - 1)) * 300).toFixed(1)},${(52 - ((v - low) / span) * 48).toFixed(1)}`).join(' ');
  return html`<svg class="spark" viewBox="0 0 300 56" preserveAspectRatio="none" role="img" aria-label="Profit for the last 30 days"><polyline points="${points}"/></svg>`;
};

async function home(ctx) {
  const { env, settings } = ctx;
  const at = now();
  const orders = counted(ctx, await paidOrders(env));
  const expenses = await all(env, 'SELECT * FROM expenses');
  const today = dayKey(at);
  const todays = orders.filter((o) => dayKey(o.paid_at) === today);
  const sales = profit(todays, []).sales;
  const split = [['shopify', 'Shopify'], ['whop', 'Whop']]
    .map(([source, name]) => [name, profit(todays.filter((o) => o.source === source), []).sales])
    .filter(([, cents]) => cents > 0);
  const week = profit(orders.filter((o) => o.paid_at > weekAgo(at)), expenses.filter((e) => e.day > dayKey(weekAgo(at)))).profit;
  const toShip = orders.filter((o) => o.status === 'new');
  const problems = orders.filter((o) => needsHer(o, at));
  const days = Array.from({ length: 30 }, (_, i) => dayKey(at - (29 - i) * DAY));
  const daily = days.map((d) => profit(orders.filter((o) => dayKey(o.paid_at) === d), expenses.filter((e) => e.day === d)).profit);

  const ads = (await adResults(ctx)).filter((r) => r.src).slice(0, 3);
  const steps = await setupSteps(ctx);
  const list = await accounts(env);
  const need = [
    ...steps.filter((s) => !s.done && !s.optional).map((s) => [`/admin/start#${s.id}`, s.title]),
    ...list.filter((a) => !a.done && !a.optional).map((a) => [`/admin/start?open=${a.id}#${a.id}`, a.title]),
  ];
  // Your name first, then the accounts that take money and send email, then the rest.
  const rank = ([href]) => (href.endsWith('#details') ? 0 : href.includes('?open=') ? 1 : 2);
  need.sort((a, b) => rank(a) - rank(b));
  const todos = [];
  for (const o of problems.slice(0, 2)) todos.push([`/admin/orders/${o.id}`, o.delay_reply === 'cancel' ? `Order #${o.id}: she wants her money back` : missedNewDate(o, at) ? `Order #${o.id} missed the new date. Ship it or refund it` : `Order #${o.id} is late. Tell her today`]);
  for (const o of toShip.filter((o) => !needsHer(o, at))) todos.push([`/admin/orders/${o.id}`, `Send order #${o.id} to your supplier`]);
  todos.push(...need);
  todos.push(['/admin/research', 'Look for a new product'], ['/admin/friends', 'Text a friend your link'], ['/admin/products', 'Check your prices']);

  const health = problems.length ? `${problems.length === 1 ? 'One order needs' : `${problems.length} orders need`} you today.`
    : toShip.length ? 'You have sales to send out. Nice work.'
    : need.length ? `${need.length} setup step${need.length === 1 ? '' : 's'} left before you are ready.`
    : 'Everything looks good today.';

  return view(ctx, { title: 'Home', active: '/admin', body: html`
<h1>Hi, ${settings.owner_name}</h1><p>${health}</p>
${need.length ? html`<a class="card todo" href="/admin/start">Set up your shop: ${list.filter((a) => a.done).length} of ${list.length} accounts connected</a>` : ''}
<div class="tiles">
<a class="tile" href="/admin/money"><span>Sales today</span><b>${usd(sales)}</b>${split.length ? html`<small>${split.map(([name, cents]) => `${usd(cents)} from ${name}`).join(', ')}</small>` : ''}</a>
<a class="tile" href="/admin/money"><span>Profit this week</span><b>${usd(week)}</b></a>
<a class="tile" href="/admin/orders"><span>Orders to send</span><b>${toShip.length}</b></a>
<a class="tile" href="/admin/orders"><span>Problems</span><b>${problems.length}</b></a></div>
<h2>Today's 3 things</h2>
${todos.slice(0, 3).map(([href, text]) => html`<a class="card todo" href="${href}">${text}</a>`)}
<h2>Profit, last 30 days</h2><div class="card">${sparkline(daily)}<p class="hint">${usd(daily.reduce((a, b) => a + b, 0))} after product costs, card fees and what you spent.</p></div>
${ads.length ? html`<h2>How your ads did</h2><div class="card">${resultLines(ads)}<p><a href="/admin/ads">Open Ads</a></p></div>` : ''}
<p><a href="/">See my shop</a></p>` });
}

export async function admin(req, env, url, exec) {
  const path = url.pathname.replace(/\/+$/, '') || '/admin';
  const settings = await loadSettings(env);
  const session = await getSession(env, req);
  if (!session) return door(req, env, path, settings);
  if (['/admin/login', '/admin/setup'].includes(path)) return redirect('/admin');

  const ctx = { req, env, url, path, session, settings, origin: url.origin, mode: await modeOf(env), seg: path.split('/').slice(2), form: null, exec };
  if (req.method === 'POST') {
    if (!sameOrigin(req)) return new Response('Refused', { status: 403 });
    ctx.form = await req.formData();
    if (!safeEqual(String(ctx.form.get('csrf') || ''), session.csrf)) return view(ctx, { title: 'Try again', active: '', status: 403, flash: 'This page was old. Go back, reload it and try again.', bad: true, body: html`<p><a class="btn" href="/admin">Home</a></p>` });
    if (path === '/admin/logout') return redirect('/admin/login', [await endSession(env, session)].filter(Boolean));
  }
  if (path === '/admin') return home(ctx);

  for (const routes of [shopRoutes, talkRoutes, setupRoutes, tiktokRoutes, dropRoutes, adsRoutes]) {
    const res = await routes(ctx);
    if (res) return res;
  }
  return view(ctx, { title: 'Not found', active: '', status: 404, body: html`<h1>That page is not here</h1><p><a class="btn" href="/admin">Home</a></p>` });
}
