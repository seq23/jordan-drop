// Messages, Friends, Reviews and Suppliers. Nothing here sends a text or an email by itself.
import { html, raw, all, one, run, now, fmtDate, clip } from '../lib/core.js';
import { hidden } from '../pages/layout.js';
import { allow } from '../lib/security.js';
import { sendEmail, emailReady } from '../lib/email.js';
import { TEMPLATES, context, fill } from '../lib/templates.js';
import { fitMessage } from '../lib/research.js';
import { getOrder, paidOrders } from '../lib/orders.js';
import { cleanPhone, parseList, buildText, draftText, smsLink, MAX_TEXT } from '../lib/friends.js';
import { markFriend } from '../lib/reviews.js';
import { SUPPLIERS } from '../lib/suppliers.js';
import { view, go, post, field, copyButton, messageBox } from './common.js';

const notFound = (ctx) => view(ctx, { title: 'Not found', active: '', status: 404, body: html`<h1>That is not here</h1><p><a class="btn" href="/admin">Home</a></p>` });
const TABS = [['customers', 'Buyers'], ['suppliers', 'Suppliers'], ['creators', 'Creators']];
const known = (id) => TEMPLATES.find((t) => t.id === id);

async function filled(ctx, id, order) {
  const product = await one(ctx.env, "SELECT * FROM products WHERE status='live' ORDER BY is_sample ASC, id DESC LIMIT 1");
  return { ...fill(id, context({ settings: ctx.settings, origin: ctx.origin, order, product })), tab: known(id).tab };
}

async function messagesPage(ctx, { tab, order, made, note = '', bad = false } = {}) {
  const { env, url } = ctx;
  const pickedTab = TABS.some(([id]) => id === tab) ? tab : TABS.some(([id]) => id === url.searchParams.get('tab')) ? url.searchParams.get('tab') : 'customers';
  const orderId = url.searchParams.get('order');
  const chosen = order === undefined ? (orderId ? await getOrder(env, orderId) : null) : order;
  const orders = pickedTab === 'customers' ? (await paidOrders(env)).slice(0, 15) : [];
  const boxes = [];
  for (const t of TEMPLATES.filter((t) => t.tab === pickedTab && t.id !== made?.id)) {
    if (t.needs === 'order' && !chosen) continue;
    boxes.push(await messageBox(ctx, { id: t.id, msg: await filled(ctx, t.id, chosen), order: chosen }));
  }
  const first = made ? await messageBox(ctx, { id: made.id, msg: made, order: chosen, open: true }) : '';
  return view(ctx, { title: 'Messages', active: '/admin/messages', flash: note || undefined, bad, body: html`
<h1>Messages</h1>
<p>Tap one to open it. It is already filled in. You can change any word.</p>
<div class="chips">${TABS.map(([id, label]) => html`<a href="/admin/messages?tab=${id}"${id === pickedTab ? raw(' aria-current="page"') : ''}>${label}</a>`)}</div>
${pickedTab === 'customers' ? html`<form method="get" action="/admin/messages"><label for="order">Which order is it about?</label>
<select id="order" name="order"><option value="">No order</option>${orders.map((o) => html`<option value="${o.id}"${chosen?.id === o.id ? raw(' selected') : ''}>#${o.id} ${o.name} ${fmtDate(o.paid_at)}</option>`)}</select>
<p><button class="quiet">Fill in from this order</button></p></form>` : ''}
${first}${boxes}
${pickedTab === 'customers' && !chosen ? html`<p class="hint">Pick an order to see the order messages.</p>` : ''}` });
}

async function messageRoutes(ctx, action) {
  const { env, req } = ctx;
  if (req.method !== 'POST') return messagesPage(ctx);
  if (action !== 'send') return notFound(ctx);
  const id = field(ctx, 'template');
  const t = known(id);
  if (!t) return go('/admin/messages');
  const order = field(ctx, 'order') ? await getOrder(env, field(ctx, 'order')) : null;
  const msg = { id, title: t.title, tab: t.tab, subject: clip(field(ctx, 'subject'), 150), body: clip(field(ctx, 'body'), 4000) };
  if (field(ctx, 'do') === 'fit') {
    if (!(await allow(env, 'ai', 40, 60 * 60 * 1000))) return messagesPage(ctx, { tab: t.tab, order, made: msg, note: 'That is a lot of asks in one hour. Try again later.', bad: true });
    const better = await fitMessage(env, { body: msg.body, order, ask: order?.issue || '' });
    if (!better.ok) return messagesPage(ctx, { tab: t.tab, order, made: msg, note: `Your words are unchanged. ${better.why}`, bad: true });
    return messagesPage(ctx, { tab: t.tab, order, made: { ...msg, body: better.text }, note: 'Here is a new version. Read it before you send it.' });
  }
  if (field(ctx, 'do') === 'email') {
    // Only to the buyer on the order, never to an address typed in here.
    if (t.tab !== 'customers' || !order?.email || !msg.body) return messagesPage(ctx, { tab: t.tab, order, made: msg, note: 'Pick an order first.', bad: true });
    if (!(await emailReady(env))) return messagesPage(ctx, { tab: t.tab, order, made: msg, note: 'Email is not set up yet. Use Copy or Open in my email.', bad: true });
    const sent = await sendEmail(env, { to: order.email, subject: msg.subject, body: msg.body, orderId: order.id, kind: id });
    return messagesPage(ctx, { tab: t.tab, order, made: msg, note: sent.sent ? `Sent to ${order.email}.` : `It did not send. ${sent.why}`, bad: !sent.sent });
  }
  return messagesPage(ctx, { tab: t.tab, order, made: msg });
}

const shareLink = (ctx, product) => `${ctx.origin}${product ? `/p/${product.slug}` : '/'}`;

async function friendsPage(ctx, { note = '', bad = false, leftOut = [] } = {}) {
  const { env, origin } = ctx;
  const friends = await all(env, 'SELECT * FROM friends ORDER BY texted_at IS NOT NULL, id DESC LIMIT 200');
  const live = await all(env, "SELECT name, slug FROM products WHERE status='live' AND is_sample=0 ORDER BY id DESC LIMIT 20");
  const link = `${origin}/`;
  const every = friends.map((f) => `${f.name} ${f.phone}\n${f.message}`).join('\n\n');
  return view(ctx, { title: 'Friends', active: '/admin/friends', flash: note || undefined, bad, body: html`
<h1>Tell your friends</h1>
<p>Type a friend. We write the text. You send it from your own phone. This app never sends texts.</p>
<div class="card"><p>Your shop link</p><input id="shop-link" readonly value="${link}"><p>${copyButton('shop-link', 'Copy link')}</p></div>
<form method="post" action="/admin/friends/add">${hidden(ctx.session.csrf)}
<label for="list">Name and number <small>One friend on each line, like: Kay 555-201-3344</small></label><textarea id="list" name="list" rows="3" maxlength="3000" required></textarea>
${live.length ? html`<label for="slug">What should the link show?</label><select id="slug" name="slug"><option value="">My whole shop</option>${live.map((p) => html`<option value="${p.slug}">${p.name}</option>`)}</select>` : ''}
<p><button class="full">Write their texts</button></p></form>
${leftOut.length ? html`<div class="flash bad">These lines were not added. Check the number: ${leftOut.join('; ')}</div>` : ''}
${friends.map((f) => html`<div class="card"><div class="spread"><h2>${f.name}</h2><span class="muted">${f.phone}</span></div>
<form method="post" action="/admin/friends/save">${hidden(ctx.session.csrf)}<input type="hidden" name="id" value="${f.id}">
<textarea id="f${f.id}" name="message" rows="7" maxlength="${MAX_TEXT}" aria-label="Text for ${f.name}">${f.message}</textarea>
<p class="row"><a class="btn" href="${smsLink(f.phone, f.message)}">Text her</a> ${copyButton(`f${f.id}`)} <button class="quiet">Save changes</button></p></form>
<div class="row">${f.texted_at ? html`<span class="pill">Sent ${fmtDate(f.texted_at)}</span>` : post(ctx, '/admin/friends/texted', 'I sent it', { fields: { id: f.id }, link: true })}${post(ctx, '/admin/friends/remove', 'Delete', { fields: { id: f.id }, link: true })}</div></div>`)}
${friends.length > 1 ? html`<details class="card"><summary>Copy them all</summary><textarea id="every" rows="10" readonly>${every}</textarea><p>${copyButton('every', 'Copy all')}</p></details>` : ''}
<p class="hint">Only text people you know. If someone asks you to stop, delete them here.</p>` });
}

async function friendRoutes(ctx, action) {
  const { env, req } = ctx;
  if (req.method !== 'POST') return friendsPage(ctx);
  const id = Number(field(ctx, 'id')) || 0;
  if (action === 'add') {
    const { friends, bad } = parseList(field(ctx, 'list'));
    if (!friends.length) return friendsPage(ctx, { note: 'Nobody was added. Write a name, then a 10 digit number.', bad: true, leftOut: bad });
    const slug = field(ctx, 'slug');
    const product = slug ? await one(env, "SELECT slug, name FROM products WHERE slug=?1 AND status='live' AND is_sample=0", slug) : null;
    const link = shareLink(ctx, product);
    const names = product ? [product.name] : (await all(env, "SELECT name FROM products WHERE status='live' AND is_sample=0 ORDER BY id DESC LIMIT 3")).map((p) => p.name);
    // One draft for the whole list, with each friend's first name put in by code.
    const draft = (await allow(env, 'ai', 40, 60 * 60 * 1000)) ? await draftText(env, { name: '{name}', link, products: names }) : null;
    for (const f of friends) {
      const phone = cleanPhone(f.phone);
      const first = f.name.split(/\s+/)[0];
      const message = draft?.ok ? draft.text.replaceAll('{name}', first) : buildText(f.name, draft?.middle, link);
      await run(env, 'INSERT INTO friends (name, phone, message, created_at) VALUES (?1,?2,?3,?4) ON CONFLICT(phone) DO UPDATE SET name=?1, message=?3', f.name, phone, message, now());
    }
    return friendsPage(ctx, { note: `${friends.length} ${friends.length === 1 ? 'text is' : 'texts are'} ready. Tap "Text her" to send.`, leftOut: bad });
  }
  if (action === 'save') {
    const message = clip(field(ctx, 'message'), MAX_TEXT);
    if (!message) return friendsPage(ctx, { note: 'A text cannot be empty.', bad: true });
    await run(env, 'UPDATE friends SET message=?2 WHERE id=?1', id, message);
    return go('/admin/friends', 'saved');
  }
  if (action === 'texted') {
    await run(env, 'UPDATE friends SET texted_at=?2 WHERE id=?1 AND texted_at IS NULL', id, now());
    return go('/admin/friends', 'texted');
  }
  if (action === 'remove') {
    await run(env, 'DELETE FROM friends WHERE id=?1', id);
    return go('/admin/friends', 'removed');
  }
  return notFound(ctx);
}

async function reviewsPage(ctx) {
  const list = await all(ctx.env, 'SELECT r.*, p.name AS product FROM reviews r LEFT JOIN products p ON p.id = r.product_id ORDER BY r.id DESC LIMIT 100');
  return view(ctx, { title: 'Reviews', active: '/admin/reviews', body: html`
<h1>Reviews</h1>
<p>Only people who bought can write one. Every review shows, good or bad. You cannot edit or hide them. That is the law and it builds trust.</p>
${list.map((r) => html`<div class="card"><p><b>${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</b> ${r.product || ''}${r.test ? html` <span class="pill">Test</span>` : ''}</p>
<p>${r.body}</p><p class="muted">${r.name}, ${fmtDate(r.created_at)}${r.friend || r.friend_self ? '. Shows as "Friend of the owner"' : ''}</p>
${r.friend || r.friend_self ? '' : post(ctx, '/admin/reviews/friend', 'This is my friend or family', { fields: { id: r.id }, link: true })}</div>`)}
${list.length ? '' : html`<p>No reviews yet. When an order arrives, send the "ask for a review" message.</p><p><a class="btn" href="/admin/orders">Orders</a></p>`}` });
}

async function reviewRoutes(ctx, action) {
  if (ctx.req.method !== 'POST') return reviewsPage(ctx);
  if (action !== 'friend') return notFound(ctx);
  await markFriend(ctx.env, Number(field(ctx, 'id')) || 0);
  return go('/admin/reviews', 'saved');
}

function suppliersPage(ctx) {
  const q = clip(ctx.url.searchParams.get('q') || '', 80);
  return view(ctx, { title: 'Suppliers', active: '/admin/suppliers', body: html`
<h1>Where to buy</h1>
<p>Type what you want. Then tap a shop to search it there.</p>
<form method="get" action="/admin/suppliers"><label for="q">What are you looking for?</label><input id="q" name="q" value="${q}" maxlength="80" placeholder="satin clutch"><p><button class="full">Make the links</button></p></form>
${SUPPLIERS.map((s) => html`<div class="card"><div class="spread"><h2>${s.name}</h2><a class="btn quiet" href="${q ? s.search(q) : s.home}" target="_blank" rel="noopener">${q ? 'Search' : 'Open'}</a></div><p class="muted">${s.use}</p></div>`)}
<p class="hint">Before you sell it: order one to yourself. Skip fakes of big brands, eye makeup you cannot check, and slow shipping.</p>` });
}

export async function talkRoutes(ctx) {
  const [area, a] = ctx.seg;
  if (area === 'messages') return messageRoutes(ctx, a);
  if (area === 'friends') return friendRoutes(ctx, a);
  if (area === 'reviews') return reviewRoutes(ctx, a);
  if (area === 'suppliers') return suppliersPage(ctx);
  return null;
}
