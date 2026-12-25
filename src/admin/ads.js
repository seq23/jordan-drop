// The Ads page: words, pictures, tagged links, a small test, and ads on Meta and TikTok that start switched off.
import { html, all, one, run, now, clip } from '../lib/core.js';
import { view, field, saveImage, counted, dayKey, copyButton, go } from './common.js';
import { hidden } from '../pages/layout.js';
import { usd, parseCents, profit } from '../lib/money.js';
import { paidOrders } from '../lib/orders.js';
import {
  PLACES, MANAGERS, cleanTag, utmLink, breakeven, testPlan, TEST_CENTS, writePack, savedPack, disclosure,
  metaKeys, tiktokKeys, makeMeta, makeTikTok, madeRuns, postizChannels, schedulePost,
} from '../lib/ads.js';

export const SHAPES = [['square', 'Square, for feeds', 1080, 1080], ['feed', 'Tall feed post', 1080, 1350], ['tall', 'Full screen, for stories and TikTok', 1080, 1920]];

// Only real boxes that are on her shop. Nobody should pay to show a practice box.
const boxes = (env) => all(env, "SELECT * FROM products WHERE status = 'live' AND is_sample = 0 ORDER BY id");

const placeName = (src) => (PLACES.find(([k]) => k === src) || [src, src])[1];

// ---- what each ad brought in ----

// One row for each tagged ad that made a sale or that she entered money for.
export async function adResults(ctx) {
  const rows = new Map();
  const row = (key) => {
    if (!rows.has(key)) rows.set(key, { key, orders: [], spent: [] });
    return rows.get(key);
  };
  for (const o of counted(ctx, await paidOrders(ctx.env))) {
    if (o.ad_src && !['refunded', 'canceled', 'pending'].includes(o.status)) row(`${o.ad_src}/${o.ad_name || ''}`).orders.push(o);
  }
  for (const e of await all(ctx.env, "SELECT cents, note FROM expenses WHERE kind = 'ads' LIMIT 500")) {
    row(String(e.note).startsWith('ad:') ? String(e.note).slice(3) : '').spent.push(e);
  }
  return [...rows.values()].map((r) => {
    const [src, name] = r.key.split('/');
    return { src, name: name || '', count: r.orders.length, ...profit(r.orders, r.spent) };
  }).sort((a, b) => b.profit - a.profit);
}

export const resultLines = (rows) => rows.map((r) => html`<p><b>${r.src ? `${placeName(r.src)}${r.name ? `, ${r.name}` : ''}` : 'Ad money not tied to one ad'}</b><br>
${r.count === 1 ? '1 sale' : `${r.count} sales`}, ${usd(r.sales)} taken in. ${r.spend ? `${usd(r.spend)} spent on ads. Sales are ${(r.sales / r.spend).toFixed(1)} times the ad money.` : 'No ad money entered.'}
${r.src ? html`<br>Left for you: <b>${usd(r.profit)}</b>` : ''}</p>`);

// ---- the first page ----

async function home(ctx, note = {}) {
  const list = await boxes(ctx.env);
  const rows = await adResults(ctx);
  return view(ctx, { title: 'Ads', active: '/admin/ads', ...note, body: html`
<h1>Ads</h1>
<p>Nothing here spends money by itself. Ads you make from here start switched off. You turn them on yourself.</p>
<div class="card"><h2>Pick a box</h2>
${list.length ? list.map((p) => html`<p><a class="btn full quiet" href="/admin/ads/${p.id}">${p.name}</a></p>`)
    : html`<p>You have no real box on your shop yet. Practice boxes are left out.</p><p><a class="btn full" href="/admin/products">Go to Products</a></p>`}</div>
<div class="card"><h2>What each ad brought in</h2>
${rows.length ? resultLines(rows) : html`<p>No sales from a tagged link yet, and no ad money entered.</p>`}</div>
<div class="card"><h2>Write down what you spent</h2>
<p class="hint">Look in the ad site for the amount. Use the same ad name as your link. To take one back, use <a href="/admin/money">Money</a>.</p>
<form method="post" action="/admin/ads/spend">${hidden(ctx.session.csrf)}
<label for="sp-src">Where</label><select id="sp-src" name="source">${PLACES.map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select>
<label for="sp-c">Campaign name</label><input id="sp-c" name="campaign" autocapitalize="off">
<label for="sp-v">Version name</label><input id="sp-v" name="content" autocapitalize="off">
<label for="sp-a">Money spent, in dollars</label><input id="sp-a" name="amount" inputmode="decimal" required>
<label for="sp-d">Day</label><input id="sp-d" name="day" type="date" value="${dayKey(now())}">
<p><button class="full">Save what I spent</button></p></form></div>
<div class="card"><h2>Where to run ads</h2>
${MANAGERS.map(([name, url, use]) => html`<p><a href="${url}" target="_blank" rel="noopener">${name}</a><br><span class="muted">${use}</span></p>`)}</div>` });
}

async function spend(ctx) {
  const source = cleanTag(field(ctx, 'source'));
  const cents = parseCents(field(ctx, 'amount'));
  if (!PLACES.some(([k]) => k === source) || !cents || cents <= 0) return home(ctx, { flash: 'Type the money you spent, like 12.50. Nothing was saved.', bad: true });
  const name = [field(ctx, 'campaign'), field(ctx, 'content')].map(cleanTag).filter(Boolean).join('.');
  const day = field(ctx, 'day');
  await run(ctx.env, 'INSERT INTO expenses (day, kind, cents, note) VALUES (?1, ?2, ?3, ?4)',
    /^\d{4}-\d\d-\d\d$/.test(day) ? day : dayKey(now()), 'ads', cents, clip(`ad:${source}/${name}`, 100));
  return go('/admin/ads', 'saved');
}

// ---- one box ----

// Her own photo only. A drawing is not a photo, so it never goes into an ad.
export function photoKey(product) {
  const image = String(product.image || '');
  if (!image || image.startsWith('/art/')) return '';
  if (image.startsWith('/img/')) return image.slice(5);
  return image.startsWith('/') ? '' : image;
}

const mockKey = (id, shape) => `mock-${id}-${shape}.png`;
const kept = async (env, id, shape) => ((await env.MEDIA.head(mockKey(id, shape))) ? mockKey(id, shape) : '');

const copyBox = (id, label, text, rows = 3) => html`<label for="${id}">${label}</label><textarea id="${id}" rows="${rows}" readonly>${text}</textarea>${copyButton(id)}`;

const packWords = (pack, store) => [
  'FIRST LINES', ...pack.hooks, '', 'VIDEO SCRIPT', pack.script, '', 'CAPTIONS', ...pack.captions, '', 'HEADLINES', ...pack.headlines, '',
  'META', pack.meta, '', 'TIKTOK', pack.tiktok, '', 'PINTEREST', pack.pinterest, '', 'SNAPCHAT', pack.snapchat, '', 'GOOGLE', pack.google, '',
  'FOR ANYONE YOU PAY OR SEND A FREE BOX', disclosure(store), '',
].join('\r\n');

function wordsCard(ctx, product, pack) {
  return html`<div class="card"><h2>1. The words</h2>
${pack ? html`<p class="hint">Read every line first. Use only what is true. Never say a product fixes skin or hair.</p>
${copyBox('w-hooks', '5 first lines for a video', pack.hooks.join('\n'), 6)}
${copyBox('w-script', 'Video script, 15 to 30 seconds', pack.script, 8)}
${copyBox('w-captions', '3 captions', pack.captions.join('\n\n'), 6)}
${copyBox('w-heads', '3 headlines', pack.headlines.join('\n'), 4)}
${[['meta', 'Meta'], ['tiktok', 'TikTok'], ['pinterest', 'Pinterest'], ['snapchat', 'Snapchat'], ['google', 'Google']].map(([k, l]) => copyBox(`w-${k}`, `Ad text for ${l}`, pack[k]))}
${copyBox('w-ad', 'Anyone you pay, or send a free box, adds this', disclosure(ctx.settings.store_name), 2)}
<p><a class="btn quiet full" href="/admin/ads/${product.id}/words.txt" download>Download all the words</a></p>`
    : html`<p>Press once. A writing helper writes the words from your box details. It can take a minute.</p>`}
<form method="post" action="/admin/ads/${product.id}/write">${hidden(ctx.session.csrf)}<button class="${pack ? 'quiet full' : 'full'}">${pack ? 'Write new words' : 'Write my ad words'}</button></form></div>`;
}

async function picturesCard(ctx, product, pack) {
  const key = photoKey(product);
  if (!key) return html`<div class="card"><h2>2. The pictures</h2><p>Add a real photo of this box first. A drawing cannot go in an ad.</p><p><a class="btn full" href="/admin/products/${product.id}">Add a photo</a></p></div>`;
  const saved = [];
  for (const [shape] of SHAPES) saved.push(await kept(ctx.env, product.id, shape));
  return html`<div class="card" data-mockup data-photo="/img/${key}" data-line="${pack?.headlines[0] || product.tagline || product.name}" data-price="${usd(product.price_cents)}" data-store="${ctx.settings.store_name}" data-csrf="${ctx.session.csrf}" data-save="/admin/ads/${product.id}/picture">
<h2>2. The pictures</h2><p class="flash bad" data-broken hidden>The photo did not load. Reload the page.</p>
${SHAPES.map(([shape, label, w, h], i) => html`<h3>${label}</h3><canvas data-shape="${shape}" width="${w}" height="${h}" role="img" aria-label="${label} picture of ${product.name}"></canvas>
<p class="row"><a class="btn quiet" data-down="${shape}" hidden download="${product.slug}-${shape}.png">Download</a><button type="button" class="quiet" data-keep="${shape}" hidden>Keep in my shop</button>
${saved[i] ? html`<a href="/img/${saved[i]}?v=${now()}" target="_blank" rel="noopener">See the kept one</a>` : ''}</p>
<p class="muted" data-said="${shape}" role="status"></p>`)}</div>
<script src="/mockup.js" defer></script>`;
}

function linkCard(ctx, product) {
  const q = ctx.url.searchParams;
  const source = PLACES.some(([k]) => k === q.get('source')) ? q.get('source') : 'meta';
  const campaign = cleanTag(q.get('campaign')) || cleanTag(product.slug);
  const content = cleanTag(q.get('content') ?? 'a');
  return html`<div class="card" id="link"><h2>3. Your tagged link</h2>
<p>Use this link in the ad. A sale that comes from it shows up under this ad's name.</p>
<form method="get" action="/admin/ads/${product.id}#link">
<label for="ln-src">Where the link goes</label><select id="ln-src" name="source">${PLACES.map(([k, l]) => html`<option value="${k}"${k === source ? ' selected' : ''}>${l}</option>`)}</select>
<label for="ln-c">Campaign name</label><input id="ln-c" name="campaign" value="${campaign}" autocapitalize="off">
<label for="ln-v">Version name</label><input id="ln-v" name="content" value="${content}" autocapitalize="off">
<p><button class="quiet full">Make the link</button></p></form>
${copyBox('ln-out', 'Your link', utmLink(ctx.origin, `/p/${product.slug}`, { source, campaign, content }))}</div>`;
}

// What she typed about money, read the same way for the page and for the button that makes the ad.
function money(product, ship, daily) {
  const shipCents = Math.max(parseCents(ship) || 0, 0);
  const even = breakeven(product, shipCents);
  const known = Number(product.cost_cents) > 0;
  return { ship: shipCents, even, known, plan: known ? testPlan(even, parseCents(daily) || 1000) : null };
}

function planCard(ctx, product, m) {
  return html`<div class="card" id="plan"><h2>4. A small test, ${usd(TEST_CENTS)} at most</h2>
<form method="get" action="/admin/ads/${product.id}#plan">
<label for="pl-s">What shipping costs you that the buyer does not pay back, in dollars</label><input id="pl-s" name="ship" inputmode="decimal" value="${(m.ship / 100).toFixed(2)}">
<label for="pl-d">Most to spend in one day, in dollars (1 to 50)</label><input id="pl-d" name="daily" inputmode="decimal" value="${((m.plan?.daily ?? 1000) / 100).toFixed(2)}">
<p><button class="quiet full">Work out my test</button></p></form>
${!m.known ? html`<p class="flash bad">Add what this box costs you first. Without it, the shop cannot tell if an ad makes money.</p><p><a class="btn full" href="/admin/products/${product.id}">Add the cost</a></p>`
    : !m.plan ? html`<p class="flash bad">At this price you lose money on every sale, before any ad. Raise the price or find a cheaper box.</p>`
      : html`<p>You can pay up to <b>${usd(m.even)}</b> in ads for one sale and not lose money.</p>
<p>Spend ${usd(m.plan.daily)} a day for about ${m.plan.days === 1 ? '1 day' : `${m.plan.days} days`}.</p>
<ul>${m.plan.rules.map((r) => html`<li>${r}</li>`)}</ul>`}</div>`;
}

async function makeCard(ctx, product, pack, m) {
  const meta = await metaKeys(ctx.env);
  const tiktok = await tiktokKeys(ctx.env);
  const runs = (await madeRuns(ctx.env, product.id)).filter((r) => r.platform === 'meta' || r.platform === 'tiktok');
  const carry = html`<input type="hidden" name="ship" value="${(m.ship / 100).toFixed(2)}"><input type="hidden" name="daily" value="${((m.plan?.daily ?? 1000) / 100).toFixed(2)}">`;
  const connect = (name) => html`<p>${name} is not connected. <a href="/admin/connections">Connect it</a> to make ads from here.</p>`;
  return html`<div class="card" id="make"><h2>5. Make it, switched off</h2>
<p>This puts the ad on your own ad account, switched off. It spends nothing. You turn it on there, or never.</p>
${!m.plan ? html`<p class="muted">Finish the test in step 4 first.</p>` : html`
<h3>Meta</h3>${!meta ? connect('Meta') : !pack ? html`<p class="muted">Write the words in step 1 first.</p>` : !photoKey(product) ? html`<p class="muted">Add a real photo first.</p>`
    : html`<form method="post" action="/admin/ads/${product.id}/meta">${hidden(ctx.session.csrf)}${carry}<button class="full">Make it on Meta, paused (${usd(m.plan.daily)} a day)</button></form>`}
<h3>TikTok</h3>${!tiktok ? connect('TikTok') : html`<p class="hint">This makes an empty campaign. You add your video on TikTok. Under ${usd(5000)} a day, you set the daily limit there too.</p>
<form method="post" action="/admin/ads/${product.id}/tiktok">${hidden(ctx.session.csrf)}${carry}<button class="quiet full">Make it on TikTok, switched off</button></form>`}`}
${runs.map((r) => html`<p class="muted">${r.platform === 'meta' ? 'Meta' : 'TikTok'}, ${dayKey(r.created_at)}: ${r.note || 'Still being made.'}</p>`)}</div>`;
}

async function postCard(ctx, product, pack) {
  const channels = await postizChannels(ctx.env);
  const body = channels === null ? html`<p>Postiz can post your caption to TikTok and Instagram later, on the day you pick. <a href="/admin/connections">Connect Postiz</a> to use it.</p>`
    : !channels.length ? html`<p>Postiz shows no TikTok or Instagram account, or it did not answer. Check in Postiz, then reload.</p>`
      : html`<form method="post" action="/admin/ads/${product.id}/post">${hidden(ctx.session.csrf)}
${channels.map((c) => html`<label class="check"><input type="checkbox" name="pick" value="${c.id}"> ${c.name} (${c.kind.startsWith('instagram') ? 'Instagram' : 'TikTok'})</label>`)}
<label for="po-t">Words</label><textarea id="po-t" name="text" rows="4">${pack?.captions[0] || ''}</textarea>
<label for="po-w">Day and time, New York time</label><input id="po-w" name="when" type="datetime-local" required>
<p class="hint">This one is public. It posts to your account at that time unless you delete it in Postiz.</p>
<p><button class="full">Plan this post</button></p></form>`;
  return html`<div class="card" id="post"><h2>6. Plan a free post</h2>${body}</div>`;
}

async function boxPage(ctx, product, note = {}, m = money(product, ctx.url.searchParams.get('ship'), ctx.url.searchParams.get('daily'))) {
  const pack = await savedPack(ctx.env, product.id);
  return view(ctx, { title: `Ads: ${product.name}`, active: '/admin/ads', ...note, body: html`
<p><a href="/admin/ads">All ads</a></p>
<h1>Ads for ${product.name}</h1>
${wordsCard(ctx, product, pack)}
${await picturesCard(ctx, product, pack)}
${linkCard(ctx, product)}
${planCard(ctx, product, m)}
${await makeCard(ctx, product, pack, m)}
${await postCard(ctx, product, pack)}` });
}

// The picture Meta and Postiz get: the kept mock-up when there is one, else her plain photo.
async function postImage(env, product, shapes) {
  for (const shape of shapes) {
    const key = await kept(env, product.id, shape);
    if (key) return key;
  }
  return photoKey(product);
}

const said = (ctx, product, r, m) => boxPage(ctx, product, { flash: r.say, bad: !r.ok }, m);

async function act(ctx, product, what) {
  const { env } = ctx;
  if (what === 'write') {
    const r = await writePack(env, product);
    return boxPage(ctx, product, { flash: r.ok ? 'Your words are ready. Read every line before you use it.' : r.say, bad: !r.ok });
  }
  if (what === 'picture') {
    const shape = field(ctx, 'shape');
    const file = ctx.form.get('file');
    if (!SHAPES.some(([s]) => s === shape)) return Response.json({ ok: false }, { status: 400 });
    const r = await saveImage(env, file, { name: mockKey(product.id, shape), only: 'png' });
    return Response.json({ ok: !!(r.ok && r.key) }, { status: r.ok && r.key ? 200 : 400 });
  }
  if (what === 'meta' || what === 'tiktok') {
    const m = money(product, field(ctx, 'ship'), field(ctx, 'daily'));
    if (!m.plan) return said(ctx, product, { ok: false, say: 'At this price or cost, an ad cannot make money. Nothing was made.' }, m);
    if (what === 'tiktok') return said(ctx, product, await makeTikTok(env, { product, capCents: m.plan.daily }), m);
    const pack = await savedPack(env, product.id);
    if (!pack) return said(ctx, product, { ok: false, say: 'Write the words first. Nothing was made.' }, m);
    const link = utmLink(ctx.origin, `/p/${product.slug}`, { source: 'meta', campaign: product.slug, content: 'a' });
    return said(ctx, product, await makeMeta(env, { product, pack, capCents: m.plan.daily, link, imageKey: await postImage(env, product, ['square']) }), m);
  }
  if (what === 'post') {
    const channels = (await postizChannels(env)) || [];
    const pick = ctx.form.getAll('pick').map(String);
    const chosen = channels.filter((c) => pick.includes(c.id));
    const insta = chosen.some((c) => c.kind.startsWith('instagram'));
    const imageKey = await postImage(env, product, insta ? ['feed', 'square'] : ['tall']);
    return said(ctx, product, await schedulePost(env, { productId: product.id, channels, pick, text: field(ctx, 'text').slice(0, 2000), when: field(ctx, 'when'), imageKey }));
  }
  return null;
}

export async function adsRoutes(ctx) {
  const [area, id, what] = ctx.seg;
  if (area !== 'ads') return null;
  const posting = ctx.req.method === 'POST';
  if (!id) return posting ? null : home(ctx);
  if (id === 'spend') return posting ? spend(ctx) : null;
  const product = await one(ctx.env, "SELECT * FROM products WHERE id = ?1 AND status = 'live' AND is_sample = 0", Number(id) || 0);
  if (!product) return null;
  if (posting) return act(ctx, product, what);
  if (!what) return boxPage(ctx, product);
  if (what === 'words.txt') {
    const pack = await savedPack(ctx.env, product.id);
    if (!pack) return null;
    return new Response(packWords(pack, ctx.settings.store_name), { headers: {
      'content-type': 'text/plain; charset=utf-8', 'content-disposition': 'attachment; filename="ad-words.txt"',
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    } });
  }
  return null;
}
