// The admin door and Home. Every screen behind it needs her passcode.
import { html, page, redirect, settings as loadSettings, getSetting, setSetting, all, now, DAY, readForm } from '../lib/core.js';
import { getSession, endSession, sameOrigin, safeEqual } from '../lib/security.js';
import { hidden } from '../pages/layout.js';
import { door } from './door.js';
import { usd, profit } from '../lib/money.js';
import { paidOrders, missedNewDate } from '../lib/orders.js';
import { accounts } from '../lib/providers.js';
import { view, go, modeOf, moneyBadge, counted, dayKey, needsHer, setupSteps, weekAgo } from './common.js';
import { shopRoutes } from './shop.js';
import { talkRoutes } from './talk.js';
import { setupRoutes } from './setup.js';
import { tiktokRoutes } from './tiktok.js';
import { dropRoutes } from './drop.js';
import { adsRoutes, adResults, resultLines } from './ads.js';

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
<p>${moneyBadge(ctx)}</p>
${need.length ? html`<a class="card todo" href="/admin/start">Set up your shop: ${list.filter((a) => a.done).length} of ${list.length} accounts connected</a><p><a href="/admin/guide">New here? Read the Set up guide</a></p>` : ''}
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
  // A reset link works even on a phone that is still signed in.
  if (!session || ['/admin/reset', '/admin/forgot'].includes(path)) return door(req, env, url, path, settings, exec);
  if (['/admin/login', '/admin/setup'].includes(path)) return redirect('/admin');

  const ctx = { req, env, url, path, session, settings, origin: url.origin, mode: await modeOf(env), seg: path.split('/').slice(2), form: null, exec };
  if (req.method === 'POST') {
    if (!sameOrigin(req)) return new Response('Refused', { status: 403 });
    ctx.form = await readForm(req);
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
