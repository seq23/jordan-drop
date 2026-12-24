// Research, Products, Orders and Money.
import { html, raw, all, one, run, now, DAY, fmtDate, slugify, clip, getSetting } from '../lib/core.js';
import { pingIndexNow } from '../lib/indexnow.js';
import { connection, publishProduct, pullOrders, sendTracking } from '../lib/shopify.js';
import { connection as whopConnection, publishToWhop, readClub, createClub, clubMembers, pullWhop, sendWhopTracking } from '../lib/whop.js';
import { hidden } from '../pages/layout.js';
import { usd, parseCents, marginPct, cardFee, profit } from '../lib/money.js';
import { dueBy, cancelBy, isLate, mustCancel, missedNewDate, delayOrder, delayReply, refundOrder, advance, getOrder, paidOrders, SHIPPABLE } from '../lib/orders.js';
import { score, SLOW_DAYS, STARTERS, findIdeas, writePage } from '../lib/research.js';
import { allow, randomHex, secretHint } from '../lib/security.js';
import { sendEmail } from '../lib/email.js';
import { context, fill } from '../lib/templates.js';
import { SUPPLIERS } from '../lib/suppliers.js';
import { sendCjTest, cjItems } from '../lib/cj.js';
import { view, go, post, field, copyButton, counted, dayKey, needsHer, messageBox, saveImage, STATUS_WORDS } from './common.js';

const notFound = (ctx) => view(ctx, { title: 'Not found', active: '', status: 404, body: html`<h1>That is not here</h1><p><a class="btn" href="/admin">Home</a></p>` });
const searchLinks = (term) => html`<p class="row">${[0, 2, 5].map((i) => html`<a href="${SUPPLIERS[i].search(term)}" target="_blank" rel="noopener">${SUPPLIERS[i].name}</a>`)}</p>`;
const RULES_WORDS = { ok: 'Low rule risk', check: 'Check the label first', risk: 'Risky. Best to skip' };
const CROWD_WORDS = { low: 'Few sellers', medium: 'Some sellers', high: 'Lots of sellers' };
const TOPICS = ['A night out', 'A birthday gift', 'Hair and nails', 'Under $30', 'Holiday'];

// A cap on how often the helpers run, so a stuck button cannot use up the free daily amount.
const mayAsk = (env) => allow(env, 'ai', 40, 60 * 60 * 1000);

async function research(ctx, { note = '', bad = false } = {}) {
  const { env } = ctx;
  if (!(await one(env, 'SELECT id FROM research_picks LIMIT 1'))) {
    for (const s of STARTERS) await savePick(env, s, 'starter');
  }
  const picks = await all(env, "SELECT * FROM research_picks WHERE state = 'new' ORDER BY score DESC, id DESC LIMIT 20");
  return view(ctx, { title: 'Research', active: '/admin/research', flash: note || undefined, bad, body: html`
<h1>Find things to sell</h1>
<p>Pick a theme or type your own. The helper gives ideas. Prices and costs are guesses, so check them before you order.</p>
<form method="post" action="/admin/research/find">${hidden(ctx.session.csrf)}
<label for="topic">What kind of thing?</label><input id="topic" name="topic" list="topics" maxlength="200" placeholder="A night out">
<datalist id="topics">${TOPICS.map((t) => html`<option value="${t}">`)}</datalist>
<p><button class="full">Find ideas</button></p></form>
${picks.map((p) => html`<div class="card">
<div class="spread"><h2>${p.name}</h2><span class="tag">Score ${p.score}</span></div>
<p>${p.why}</p>
<p class="muted">Sell for ${usd(p.price_cents)}. Costs about ${usd(p.cost_cents)}. You keep about ${marginPct(p.price_cents, p.cost_cents)}%.</p>
<p><span class="pill">Ships in ${p.ship_days} days${p.ship_days > SLOW_DAYS ? ' (slow)' : ''}</span> <span class="pill">${CROWD_WORDS[p.saturation]}</span> <span class="pill">${RULES_WORDS[p.compliance]}</span></p>
${searchLinks(p.search_term)}
<div class="row">${post(ctx, '/admin/research/add', 'Add to my shop', { fields: { id: p.id }, quiet: true })}${post(ctx, '/admin/research/pass', 'Not for me', { fields: { id: p.id }, link: true })}</div></div>`)}
${picks.length ? '' : html`<p>No ideas saved. Tap "Find ideas".</p>`}` });
}

const savePick = (env, i, source) => run(env, `INSERT INTO research_picks (name,search_term,cost_cents,price_cents,ship_days,saturation,compliance,score,why,source,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)`,
  i.name, i.search_term, i.cost_cents, i.price_cents, i.ship_days, i.saturation, i.compliance, score(i), i.why, source, now());

async function freeSlug(env, name, id = 0) {
  const base = slugify(name);
  for (let n = 1; n < 50; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    if (!(await one(env, 'SELECT id FROM products WHERE slug = ?1 AND id <> ?2', slug, id))) return slug;
  }
  return `${base}-${randomHex(4)}`;
}

async function researchRoutes(ctx, action) {
  const { env, req } = ctx;
  if (req.method !== 'POST') return research(ctx);
  if (action === 'find') {
    if (!(await mayAsk(env))) return research(ctx, { note: 'That is a lot of asks in one hour. Try again later.', bad: true });
    const found = await findIdeas(env, field(ctx, 'topic'));
    if (!found.ok) return research(ctx, { note: `No new ideas this time. ${found.why}`, bad: true });
    for (const idea of found.ideas) await savePick(env, idea, found.who);
    return research(ctx, { note: `${found.ideas.length} new ideas from ${found.who === 'claude' ? 'Claude' : 'your free helper'}.` });
  }
  const pick = await one(env, "SELECT * FROM research_picks WHERE id = ?1 AND state = 'new'", Number(field(ctx, 'id')) || 0);
  if (!pick) return go('/admin/research');
  if (action === 'pass') {
    await run(env, "UPDATE research_picks SET state = 'passed' WHERE id = ?1", pick.id);
    return go('/admin/research', 'removed');
  }
  if (action !== 'add') return notFound(ctx);
  const made = await run(env, `INSERT INTO products (slug,name,price_cents,cost_cents,ship_days_min,ship_days_max,saturation,compliance,score,why,status,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'draft',?11)`,
    await freeSlug(env, pick.name), pick.name, pick.price_cents, pick.cost_cents, Math.max(1, pick.ship_days - 3), pick.ship_days, pick.saturation, pick.compliance, pick.score, pick.why, now());
  await run(env, "UPDATE research_picks SET state = 'added' WHERE id = ?1", pick.id);
  return go(`/admin/products/${made.last_row_id}`, 'added');
}

// The monthly club lives on Whop, so it shows only once Whop is connected.
async function clubCard(ctx) {
  if (!(await whopConnection(ctx.env))) return '';
  const club = await readClub(ctx.env);
  if (!club?.url) {
    return html`<div class="card"><h2>Drop Club</h2><p>Buyers pay every month on Whop to hear about new drops first. You post each drop to them in Whop, so start it only if you will.</p>
<form method="post" action="/admin/products/club">${hidden(ctx.session.csrf)}<label for="club-price">Price each month, in dollars</label><input id="club-price" name="price" inputmode="decimal" required><p><button class="full">Start my Drop Club</button></p></form></div>`;
  }
  const members = await clubMembers(ctx.env, club);
  return html`<div class="card"><h2>Drop Club</h2><p>${usd(club.price_cents)} every 30 days. ${members === null ? 'Whop did not say how many are paying.' : `${members} paying now.`}</p>
<label for="club-link">Link to share</label><input id="club-link" readonly value="${club.url}">
<p class="row">${copyButton('club-link', 'Copy link')}<a class="btn quiet" href="${club.url}" target="_blank" rel="noopener">See it on Whop</a></p></div>`;
}

async function productList(ctx, { note = '', bad = false } = {}) {
  const list = await all(ctx.env, "SELECT * FROM products WHERE status <> 'archived' ORDER BY status = 'live' DESC, id DESC");
  const club = await clubCard(ctx);
  return view(ctx, { title: 'Products', active: '/admin/products', flash: note || undefined, bad, body: html`
<h1>Your products</h1>
${post(ctx, '/admin/products/new', 'Add a product', { full: true })}
${list.map((p) => html`<a class="card todo" href="/admin/products/${p.id}"><span><b>${p.name}</b><br><small class="muted">${usd(p.price_cents)}. ${p.status === 'live' ? 'On your shop' : 'Draft'}${p.is_sample ? '. Sample' : ''}${p.in_stock ? '' : '. Sold out'}</small></span></a>`)}
${club}` });
}

// What still stops this product from going on the shop.
export function missing(p) {
  const need = [];
  if (!p.name || p.name === 'New item') need.push('a name');
  if (!p.description) need.push('a description');
  if (!p.inside) need.push('what is inside');
  if (!(p.price_cents > 0)) need.push('a price');
  if (!(p.cost_cents > 0)) need.push('what it costs you');
  if (p.compliance === 'risk') need.push('a safer item (this one is marked risky)');
  else if (p.compliance !== 'ok') need.push('your check of the label and rules (tick the box)');
  return need;
}

const dollars = (c) => (c > 0 ? (c / 100).toFixed(2) : '');

async function productForm(ctx, p, { note = '', bad = false } = {}) {
  const need = missing(p);
  const shopify = p.status === 'live' && !p.is_sample && (await connection(ctx.env));
  const whop = p.status === 'live' && !p.is_sample && (await whopConnection(ctx.env));
  const keep = p.price_cents - p.cost_cents - cardFee(p.price_cents);
  const text = (name, label, value, hint = '', extra = '') => html`<label for="${name}">${label}${hint ? html` <small>${hint}</small>` : ''}</label><input id="${name}" name="${name}" value="${value}"${raw(extra)}>`;
  const area = (name, label, value, hint = '') => html`<label for="${name}">${label}${hint ? html` <small>${hint}</small>` : ''}</label><textarea id="${name}" name="${name}" rows="4">${value}</textarea>`;
  return view(ctx, { title: p.name, active: '/admin/products', flash: note || undefined, bad, body: html`
<p><a href="/admin/products">All products</a></p>
<h1>${p.name}</h1>
<p><span class="pill pink">${p.status === 'live' ? 'On your shop' : 'Draft. Buyers cannot see it'}</span>${p.is_sample ? html` <span class="pill">Sample. It cannot be bought with real money until you publish your changes</span>` : ''}</p>
${p.price_cents > 0 && p.cost_cents > 0 ? html`<p class="${keep > 0 ? 'muted' : 'flash bad'}">Each sale keeps about ${usd(keep)} for you (${marginPct(p.price_cents, p.cost_cents)}%).</p>` : ''}
<form method="post" action="/admin/products/${p.id}/save" enctype="multipart/form-data">${hidden(ctx.session.csrf)}
${text('name', 'Name', p.name === 'New item' ? '' : p.name, '', ' maxlength="80" required')}
${area('inside', 'What is inside', p.inside, 'One thing on each line.')}
${text('price', 'Price the buyer pays, in dollars', dollars(p.price_cents), '', ' inputmode="decimal"')}
${text('cost', 'What it costs you, in dollars', dollars(p.cost_cents), 'Items plus shipping from your supplier.', ' inputmode="decimal"')}
${area('description', 'Description', p.description, 'Or save, then tap "Write it for me".')}
${text('tagline', 'Short line under the name', p.tagline, '', ' maxlength="100"')}
${text('who_for', 'Who it is for', p.who_for)}
${text('skin_notes', 'Shades, sizes or skin notes', p.skin_notes)}
<label for="photo">Photo <small>JPG, PNG or WebP. Your own photo sells best.</small></label><input id="photo" name="photo" type="file" accept="image/jpeg,image/png,image/webp">
<label class="check"><input type="checkbox" name="image_is_supplier" value="1"${p.image_is_supplier ? raw(' checked') : ''}> This photo came from my supplier</label>
${text('ship_days_min', 'Fastest it arrives, in days', p.ship_days_min, '', ' inputmode="numeric"')}
${text('ship_days_max', 'Slowest it arrives, in days', p.ship_days_max, 'You must ship by this. Be honest.', ' inputmode="numeric"')}
${text('ship_from', 'Ships from', p.ship_from)}
${text('supplier', 'Supplier name', p.supplier)}
${text('supplier_url', 'Link where you order it', p.supplier_url, '', ' inputmode="url"')}
${text('cj_vid', 'CJ item code', p.cj_vid, 'Only if you buy this from CJ. Copy the SKU of the shade or size you sell.', ' maxlength="60" autocapitalize="characters" autocorrect="off"')}
<label class="check"><input type="checkbox" name="checked" value="1"${p.compliance === 'ok' ? raw(' checked') : ''}> I checked the label and rules. No brand knock-offs, and safe to sell.</label>
<label class="check"><input type="checkbox" name="in_stock" value="1"${p.in_stock ? raw(' checked') : ''}> In stock</label>
<p><button class="full">Save</button></p></form>
<div class="row">${post(ctx, `/admin/products/${p.id}/write`, 'Write it for me', { quiet: true })}<a class="btn quiet" href="/p/${p.slug}">See the page</a></div>
${p.status === 'live'
    ? post(ctx, `/admin/products/${p.id}/hide`, 'Take it off my shop', { link: true })
    : need.length ? html`<p class="hint">Before you can publish, add ${need.join(', ')}.</p>` : post(ctx, `/admin/products/${p.id}/publish`, 'Publish to my shop', { full: true })}
${shopify ? html`<div class="card"><h2>Shopify</h2>${post(ctx, `/admin/products/${p.id}/shopify`, p.shopify_id ? 'Update it on Shopify' : 'Put it on Shopify', { full: true })}</div>` : ''}
${p.shopify_id ? html`<p class="hint">This box is also on Shopify. Taking it off your shop here does not take it off there. Do that in Shopify too.</p>` : ''}
${whop ? html`<div class="card"><h2>Whop</h2>${post(ctx, `/admin/products/${p.id}/whop`, p.whop_id ? 'Update it on Whop' : 'Sell it on Whop', { full: true })}${p.whop_url ? html`<p><a href="${p.whop_url}" target="_blank" rel="noopener">See it on Whop</a></p>` : ''}</div>` : ''}
${p.whop_id ? html`<p class="hint">This box is also on Whop. Taking it off your shop here does not take it off there. Do that in Whop too.</p>` : ''}
<h2>Find it to buy</h2>${searchLinks(p.name)}
${post(ctx, `/admin/products/${p.id}/remove`, 'Delete this product', { link: true })}` });
}

const days = (value, fallback) => { const n = Math.round(Number(value)); return n >= 1 && n <= 60 ? n : fallback; };
const getProduct = (env, id) => one(env, "SELECT * FROM products WHERE id = ?1 AND status <> 'archived'", Number(id) || 0);

// Only a page shoppers can see is worth telling a search engine about. The reply does not wait for it.
const tellSearch = (ctx, slug) => ctx.exec.waitUntil(pingIndexNow(ctx.env, ctx.origin, [`/p/${slug}`, '/']));

async function saveProduct(ctx, p) {
  const { env } = ctx;
  const price = field(ctx, 'price'), cost = field(ctx, 'cost');
  const price_cents = price ? parseCents(price) : 0, cost_cents = cost ? parseCents(cost) : 0;
  if (price_cents === null || cost_cents === null) return productForm(ctx, p, { note: 'Write money like 29 or 29.99. Nothing was saved.', bad: true });
  const supplier_url = clip(field(ctx, 'supplier_url'), 500);
  if (supplier_url && !/^https?:\/\//i.test(supplier_url)) return productForm(ctx, p, { note: 'The supplier link must start with https. Nothing was saved.', bad: true });
  const photo = await saveImage(env, ctx.form.get('photo'));
  if (!photo.ok) return productForm(ctx, p, { note: `${photo.why} Nothing was saved.`, bad: true });
  const name = clip(field(ctx, 'name'), 80) || p.name;
  const max = days(field(ctx, 'ship_days_max'), p.ship_days_max);
  const min = Math.min(days(field(ctx, 'ship_days_min'), p.ship_days_min), max);
  const compliance = field(ctx, 'checked') === '1' && p.compliance !== 'risk' ? 'ok' : p.compliance === 'ok' ? 'check' : p.compliance;
  // A published page keeps its address, so links she already shared still work.
  const slug = p.status === 'draft' && !p.is_sample ? await freeSlug(env, name, p.id) : p.slug;
  await run(env, `UPDATE products SET slug=?2,name=?3,tagline=?4,description=?5,inside=?6,who_for=?7,skin_notes=?8,price_cents=?9,cost_cents=?10,ship_days_min=?11,ship_days_max=?12,ship_from=?13,supplier=?14,supplier_url=?15,image=?16,image_is_supplier=?17,compliance=?18,in_stock=?19,cj_vid=?20 WHERE id=?1`,
    p.id, slug, name, clip(field(ctx, 'tagline'), 100), clip(field(ctx, 'description'), 1500), clip(field(ctx, 'inside'), 1000), clip(field(ctx, 'who_for'), 250), clip(field(ctx, 'skin_notes'), 300),
    price_cents, cost_cents, min, max, clip(field(ctx, 'ship_from'), 40) || 'US', clip(field(ctx, 'supplier'), 80), supplier_url,
    photo.key || p.image, field(ctx, 'image_is_supplier') === '1' ? 1 : 0, compliance, field(ctx, 'in_stock') === '1' ? 1 : 0, clip(field(ctx, 'cj_vid'), 60).trim());
  // A live page that just lost something it needs comes off the shop until it is fixed.
  const after = await getProduct(env, p.id);
  if (after.status === 'live' && !after.is_sample && missing(after).length) {
    await run(env, "UPDATE products SET status='draft' WHERE id=?1", p.id);
    return productForm(ctx, { ...after, status: 'draft' }, { note: 'Saved, and taken off your shop until the missing parts are added.', bad: true });
  }
  if (after.status === 'live' && !after.is_sample) tellSearch(ctx, after.slug);
  return go(`/admin/products/${p.id}`, 'saved');
}

async function productRoutes(ctx, id, action) {
  const { env, req } = ctx;
  if (!id) return productList(ctx);
  if (id === 'new' && req.method === 'POST') {
    const made = await run(env, "INSERT INTO products (slug,name,status,created_at) VALUES (?1,'New item','draft',?2)", `item-${randomHex(5)}`, now());
    return go(`/admin/products/${made.last_row_id}`);
  }
  if (id === 'club' && req.method === 'POST') {
    const r = await createClub(env, field(ctx, 'price'), ctx.settings.store_name);
    return productList(ctx, { note: r.say, bad: !r.ok });
  }
  const p = await getProduct(env, id);
  if (!p) return notFound(ctx);
  if (req.method !== 'POST') return productForm(ctx, p);
  if (action === 'save') return saveProduct(ctx, p);
  if (action === 'write') {
    if (!p.inside) return productForm(ctx, p, { note: 'First add what is inside and save. Then I can write it.', bad: true });
    if (!(await mayAsk(env))) return productForm(ctx, p, { note: 'That is a lot of asks in one hour. Try again later.', bad: true });
    const made = await writePage(env, p);
    if (!made.ok) return productForm(ctx, p, { note: `It could not write this time. ${made.why}`, bad: true });
    // A page already on the shop changes only when she presses Save.
    const next = { ...p, ...made.page };
    if (p.status === 'live') return productForm(ctx, next, { note: 'Here is a new version. Read it, then press Save to keep it.' });
    await run(env, 'UPDATE products SET tagline=?2, description=?3, who_for=?4 WHERE id=?1', p.id, made.page.tagline, made.page.description, made.page.who_for);
    return productForm(ctx, next, { note: 'Written. Read every line and fix anything that is not true.' });
  }
  if (action === 'publish') {
    if (missing(p).length) return productForm(ctx, p, { note: 'Not yet. Some parts are missing.', bad: true });
    await run(env, "UPDATE products SET status='live', is_sample=0 WHERE id=?1", p.id);
    tellSearch(ctx, p.slug);
    return go(`/admin/products/${p.id}`, 'live');
  }
  if (action === 'hide') {
    await run(env, "UPDATE products SET status='draft' WHERE id=?1", p.id);
    return go(`/admin/products/${p.id}`, 'hidden');
  }
  if (action === 'shopify') {
    const r = await publishProduct(env, p, ctx.origin);
    return productForm(ctx, await getProduct(env, p.id), { note: r.say, bad: !r.ok });
  }
  if (action === 'whop') {
    const r = await publishToWhop(env, p);
    return productForm(ctx, await getProduct(env, p.id), { note: r.say, bad: !r.ok });
  }
  // Retired, not erased: past orders and reviews still point at it.
  if (action === 'remove') {
    await run(env, "UPDATE products SET status='archived' WHERE id=?1", p.id);
    return go('/admin/products', 'removed');
  }
  return notFound(ctx);
}

// Orders from another shop: that shop holds her buyer's money and talks to her buyer.
const FROM = { shopify: 'Shopify', whop: 'Whop' };
const itemLines = (o) => JSON.parse(o.items);
// A month of the club has nothing to ship, so it never reads as "Delivered".
const statusWords = (o) => (o.status === 'delivered' && itemLines(o).some((l) => l.club) ? 'Club payment. Nothing to ship' : STATUS_WORDS[o.status]);
// The address is stored as plain lines (orders.js addressText).
const shipBlock = (o) => [o.name, o.address, o.phone].filter(Boolean).join('\n');

async function orderList(ctx, { note = '', bad = false } = {}) {
  const at = now();
  const orders = counted(ctx, await paidOrders(ctx.env));
  const rank = (o) => (needsHer(o, at) || o.issue ? 0 : o.status === 'new' ? 1 : 2);
  // One card for each other shop she connected: when we last looked, and a button to look now.
  const others = [];
  for (const [id, name, path, connected] of [['shopify', 'Shopify', '/admin/orders/check', connection], ['whop', 'Whop', '/admin/orders/check-whop', whopConnection]]) {
    if (!(await connected(ctx.env))) continue;
    let last = null;
    try { last = JSON.parse((await getSetting(ctx.env, `${id}_sync`)) || 'null'); } catch { /* shown as not checked yet */ }
    others.push(html`<div class="card"><p class="muted">${last ? `${name} checked ${fmtDate(last.at)}. ${last.say}` : `${name} has not been checked yet.`}</p>${post(ctx, path, `Get ${name} orders now`, { quiet: true })}</div>`);
  }
  orders.sort((a, b) => rank(a) - rank(b) || b.paid_at - a.paid_at);
  return view(ctx, { title: 'Orders', active: '/admin/orders', flash: note || undefined, bad, body: html`
<h1>Orders</h1>
${others}
${orders.map((o) => html`<a class="card todo" href="/admin/orders/${o.id}"><span><b>#${o.id} ${o.name || 'Buyer'}</b> ${usd(o.total_cents)}${o.test ? html` <span class="pill">Test</span>` : ''}${FROM[o.source] ? html` <span class="pill">From ${FROM[o.source]}</span>` : ''}<br>
<small class="${needsHer(o, at) || o.issue ? 'price' : 'muted'}">${needsHer(o, at) ? 'Needs you today' : o.issue ? 'Open this one. It needs a look' : statusWords(o)}. ${fmtDate(o.paid_at)}</small></span></a>`)}
${orders.length ? '' : html`<p>No orders yet. Share your link and they will show here.</p><p><a class="btn" href="/admin/friends">Text a friend</a></p>`}` });
}

async function orderPage(ctx, o, { note = '', bad = false, open = '' } = {}) {
  const { env, settings, origin } = ctx;
  const at = now();
  const lines = itemLines(o);
  const from = FROM[o.source];
  const late = ['new', 'sent'].includes(o.status) && isLate(o, at);
  const missed = missedNewDate(o, at);
  const c = context({ settings, origin, order: o });
  const supplierOrder = `Please ship this order.\n\n${lines.map((l) => `${l.qty} x ${l.name}`).join('\n')}\n\nShip to:\n${shipBlock(o)}\n\nNo prices or invoices in the box, please.`;
  const links = await all(env, `SELECT DISTINCT name, supplier, supplier_url FROM products WHERE id IN (${lines.map((l) => Number(l.id) || 0).join(',') || 0}) AND supplier_url <> ''`);
  const template = async (id) => messageBox(ctx, { id, msg: { ...fill(id, c), tab: id === 'chase' || id === 'damaged' ? 'suppliers' : 'customers' }, order: o, open: open === id });
  const pick = [...(o.status === 'new' ? ['order-confirmed'] : []), ...(o.delay_notice_at && SHIPPABLE.includes(o.status) ? ['delay'] : []), ...(o.status === 'shipped' ? ['shipped', 'where'] : []),
    ...(o.status === 'delivered' ? ['review-ask', 'damaged'] : []), ...(o.status === 'refunded' ? ['refunded'] : []), ...(late ? ['chase'] : [])];
  const boxes = [];
  for (const id of from ? [] : pick) boxes.push(await template(id));
  const cj = await cjBlock(ctx, o);

  return view(ctx, { title: `Order #${o.id}`, active: '/admin/orders', flash: note || undefined, bad, body: html`
<p><a href="/admin/orders">All orders</a></p>
<h1>Order #${o.id}</h1>
<p><span class="pill pink">${statusWords(o)}</span>${o.test ? html` <span class="pill">Test order. No real money</span>` : ''}${o.friend ? html` <span class="pill">Friend</span>` : ''}${from ? html` <span class="pill">From ${from}</span>` : ''}</p>
${o.issue ? html`<p class="flash bad">${o.issue}</p>` : ''}
${from ? html`<p class="flash">${from} took this payment. To give money back or write to your buyer, do it in ${from}.</p>` : ''}
${lines.some((l) => l.cost_unknown) ? html`<p class="hint">We do not know what this item cost you. Add what you paid on the <a href="/admin/money">Money page</a>.</p>` : ''}
${mustCancel(o, at) ? html`<p class="flash bad">The wait is over. The app sends her money back within the hour. If it cannot, send it yourself below.</p>` : ''}
${o.delay_reply === 'cancel' && o.status !== 'refunded' ? html`<p class="flash bad">She chose to cancel. Send her money back.</p>` : ''}
${SHIPPABLE.includes(o.status) && o.delay_needs_consent && o.delay_reply !== 'keep' && !mustCancel(o, at) ? html`<p class="flash">If she does not say yes by ${fmtDate(cancelBy(o))}, the app sends her money back. If you already shipped it, tap that now.</p>` : ''}
${missed && !mustCancel(o, at) ? html`<p class="flash bad">The new date passed and this has not shipped. If it went out, tap that now. If not, send her money back today. The law says you must.</p>` : ''}
${late && !missed && !mustCancel(o, at) ? html`<p class="flash bad">${from ? `This is late. Write to your buyer from ${from} today. Give the new date, and say they can cancel and get their money back.` : 'This is late. Tell her today.'}</p>` : ''}
<div class="card">${lines.map((l) => html`<div class="line spread"><span>${l.qty} x ${l.name}</span></div>`)}
<div class="spread totals"><span>She paid</span><b>${usd(o.total_cents)}</b></div>
<p class="muted">Paid ${fmtDate(o.paid_at)}. ${SHIPPABLE.includes(o.status) ? `Must ship by ${fmtDate(dueBy(o))}.` : ''}${o.tracking ? ` Tracking: ${o.tracking}.` : ''}${o.supplier_ref ? ` Supplier order: ${o.supplier_ref}.` : ''}</p>
<p>${o.name}<br><span class="muted">${o.email}</span></p></div>

${o.status === 'new' ? html`<h2>Send it to your supplier</h2>
<p>Copy this. Then open your supplier and place the order.</p>
<textarea id="ship" rows="9" readonly>${supplierOrder}</textarea>
<p class="row">${copyButton('ship', 'Copy order')}${links.map((l) => html`<a class="btn quiet" href="${l.supplier_url}" target="_blank" rel="noopener">Open ${l.supplier || 'supplier'}</a>`)}</p>
<form method="post" action="/admin/orders/${o.id}/sent">${hidden(ctx.session.csrf)}<label for="ref">Supplier order number <small>If you have it.</small></label><input id="ref" name="ref" maxlength="80"><p><button class="full">I ordered it</button></p></form>${cj}` : ''}
${o.status === 'sent' ? html`<h2>Has it shipped?</h2><form method="post" action="/admin/orders/${o.id}/shipped">${hidden(ctx.session.csrf)}<label for="tracking">Tracking number <small>If you have it.</small></label><input id="tracking" name="tracking" maxlength="120"><p><button class="full">It shipped</button></p></form>` : ''}
${o.status === 'shipped' ? html`<h2>Did it arrive?</h2>${post(ctx, `/admin/orders/${o.id}/delivered`, 'It arrived', { full: true })}` : ''}

${boxes.length ? html`<h2>Messages</h2>${boxes}` : ''}

${!from && SHIPPABLE.includes(o.status) && o.delay_notice_at && !o.delay_reply ? html`<div class="card"><p>Did she answer your delay note?</p><div class="row">${post(ctx, `/admin/orders/${o.id}/reply`, 'She will wait', { fields: { reply: 'keep' }, quiet: true })}${post(ctx, `/admin/orders/${o.id}/reply`, 'She wants her money back', { fields: { reply: 'cancel' }, quiet: true })}</div></div>` : ''}
${!from && SHIPPABLE.includes(o.status) && !missed && !mustCancel(o, at) ? html`<details class="card"><summary>It will be late</summary><form method="post" action="/admin/orders/${o.id}/delay">${hidden(ctx.session.csrf)}<label for="date">New date it will ship</label><input id="date" name="date" type="date" required><p><button class="quiet">Save new date</button></p></form></details>` : ''}
${!from && o.paid_at && o.status !== 'refunded' ? html`<details class="card"><summary>Send her money back</summary><p>This gives ${usd(o.total_cents)} back to her card. You cannot undo it.</p>${post(ctx, `/admin/orders/${o.id}/refund`, 'Yes, send it back')}</details>` : ''}` });
}

// CJ test send: only a practice order, only when CJ is connected. Nothing it does can ship.
async function cjBlock(ctx, o) {
  if (!o.test || o.status !== 'new') return '';
  if (o.cj_test_ref) return html`<p class="flash">CJ has a TEST order for this one, number ${o.cj_test_ref}. Nothing will ship.</p>`;
  if (!(await secretHint(ctx.env, 'cj_key'))) return '';
  const missingCode = (await cjItems(ctx.env, o)).filter((i) => !i.code);
  return html`<div class="card"><h2>Try it with CJ</h2>${missingCode.length
    ? html`<p>First add a CJ item code on the product page for: ${missingCode.map((i) => i.name).join(', ')}.</p>`
    : html`<p>This sends CJ a TEST order. CJ ships nothing and charges nothing.</p>${post(ctx, `/admin/orders/${o.id}/cj-test`, 'Send CJ a test order', { full: true, quiet: true })}`}</div>`;
}

async function orderRoutes(ctx, id, action) {
  const { env, req, settings, origin } = ctx;
  if (!id) return orderList(ctx);
  if (['check', 'check-whop'].includes(id) && req.method === 'POST') {
    const r = await (id === 'check' ? pullOrders : pullWhop)(env);
    return orderList(ctx, { note: r.say, bad: !r.ok });
  }
  const o = await getOrder(env, id);
  if (!o || !o.paid_at) return notFound(ctx);
  if (req.method !== 'POST') return orderPage(ctx, o);
  const back = `/admin/orders/${o.id}`;
  if (FROM[o.source] && ['delay', 'reply', 'refund'].includes(action)) return orderPage(ctx, o, { note: `Do this in ${FROM[o.source]}. That is where your buyer paid.`, bad: true });
  if (action === 'cj-test') {
    const r = await sendCjTest(env, o);
    return orderPage(ctx, await getOrder(env, o.id), { note: r.say, bad: !r.ok });
  }
  if (['sent', 'shipped', 'delivered'].includes(action)) {
    const moved = await advance(env, o, action, { tracking: clip(field(ctx, 'tracking'), 120), supplierRef: clip(field(ctx, 'ref'), 80) });
    if (!moved) return orderPage(ctx, o, { note: 'That step was already done.', bad: true });
    if (action !== 'shipped') return go(back, action);
    const after = await getOrder(env, o.id);
    // A Shopify order: Shopify gets the tracking number and emails the buyer itself.
    if (o.source === 'shopify') {
      const told = await sendTracking(env, after, after.tracking);
      return orderPage(ctx, after, { note: `Marked as shipped. ${told.say}`, bad: !told.ok });
    }
    if (o.source === 'whop') {
      const told = await sendWhopTracking(env, after, after.tracking);
      return orderPage(ctx, after, { note: `Marked as shipped. ${told.say} To send your buyer a note, do it in Whop.`, bad: !told.ok });
    }
    // Tell her buyer it shipped, when email is set up. If it does not go, the page says so.
    const msg = fill('shipped', context({ settings, origin, order: after }));
    const sent = after.email ? await sendEmail(env, { to: after.email, subject: msg.subject, body: msg.body, orderId: o.id, kind: 'shipped' }) : { sent: false, why: 'This order has no email.' };
    return orderPage(ctx, after, sent.sent ? { note: 'Marked as shipped, and she got an email.' } : { note: `Marked as shipped. No email went out. ${sent.why}`, bad: true, open: 'shipped' });
  }
  if (action === 'delay') {
    const day = field(ctx, 'date');
    const when = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T23:59:00-05:00`) : NaN;
    const r = await delayOrder(env, o, when);
    if (!r.ok) return orderPage(ctx, o, { note: r.error, bad: true });
    return orderPage(ctx, r.order, { note: r.needsConsent ? 'Saved. Send her this note. She must say yes, or you give her money back.' : 'Saved. Send her this note today.', open: 'delay' });
  }
  if (action === 'reply') {
    if (!(await delayReply(env, o, field(ctx, 'reply')))) return orderPage(ctx, o, { note: 'Her answer was already saved.', bad: true });
    return go(back, 'saved');
  }
  if (action === 'refund') {
    const r = await refundOrder(env, o);
    if (!r.ok) return orderPage(ctx, o, { note: r.error, bad: true });
    return go(back, 'refunded');
  }
  return notFound(ctx);
}

const SPEND = { ads: 'Ads', samples: 'Samples I bought', other: 'Other' };

async function moneyRoutes(ctx, action) {
  const { env, req } = ctx;
  let note = '';
  if (req.method === 'POST' && action === 'add') {
    const cents = parseCents(field(ctx, 'amount'));
    const kind = field(ctx, 'kind'), day = field(ctx, 'day');
    if (!cents || !SPEND[kind]) note = 'Write money like 12 or 12.50.';
    else {
      await run(env, 'INSERT INTO expenses (day,kind,cents,note) VALUES (?1,?2,?3,?4)', /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : dayKey(now()), kind, cents, clip(field(ctx, 'note'), 100));
      return go('/admin/money', 'saved');
    }
  }
  if (req.method === 'POST' && action === 'remove') {
    await run(env, 'DELETE FROM expenses WHERE id = ?1', Number(field(ctx, 'id')) || 0);
    return go('/admin/money', 'removed');
  }
  const at = now();
  const orders = counted(ctx, await paidOrders(env));
  const expenses = await all(env, 'SELECT * FROM expenses ORDER BY day DESC, id DESC LIMIT 500');
  const span = (n) => profit(orders.filter((o) => o.paid_at > at - n * DAY), expenses.filter((e) => e.day > dayKey(at - n * DAY)));
  return view(ctx, { title: 'Money', active: '/admin/money', flash: note || undefined, bad: !!note, body: html`
<h1>Money</h1>
${[[7, 'Last 7 days'], [30, 'Last 30 days']].map(([n, label]) => { const m = span(n); return html`<div class="card"><h2>${label}</h2>
<div class="spread"><span>Sales</span><b>${usd(m.sales)}</b></div><div class="spread"><span>What the items cost</span><span>${usd(m.cost)}</span></div>
<div class="spread"><span>Card fees (about)</span><span>${usd(m.fees)}</span></div><div class="spread"><span>Other spending</span><span>${usd(m.spend)}</span></div>
<div class="spread totals"><span>Profit</span><b>${usd(m.profit)}</b></div></div>`; })}
<details class="card"><summary>Write down money you spent</summary><form method="post" action="/admin/money/add">${hidden(ctx.session.csrf)}
<label for="amount">How much, in dollars</label><input id="amount" name="amount" inputmode="decimal" required>
<label for="kind">On what</label><select id="kind" name="kind">${Object.entries(SPEND).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select>
<label for="day">Day</label><input id="day" name="day" type="date" value="${dayKey(at)}">
<label for="note">Note</label><input id="note" name="note" maxlength="100">
<p><button>Save</button></p></form></details>
${expenses.slice(0, 20).map((e) => html`<div class="line spread"><span>${e.day} ${SPEND[e.kind] || e.kind} ${e.note}</span><span>${usd(e.cents)} ${post(ctx, '/admin/money/remove', 'Remove', { fields: { id: e.id }, link: true })}</span></div>`)}
<p class="hint">This is not a tax report. Keep your receipts.</p>` });
}

export async function shopRoutes(ctx) {
  const [area, a, b] = ctx.seg;
  if (area === 'research') return researchRoutes(ctx, a);
  if (area === 'products') return productRoutes(ctx, a, b);
  if (area === 'orders') return orderRoutes(ctx, a, b);
  if (area === 'money') return moneyRoutes(ctx, a);
  return null;
}
