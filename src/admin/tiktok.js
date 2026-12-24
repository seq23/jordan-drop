// Sell on TikTok Shop: her own seller account, and her boxes ready to copy or download.
import { html, all } from '../lib/core.js';
import { view, copyButton } from './common.js';

export const SELLER_CENTER = 'https://seller-us.tiktok.com/';

// Only real boxes that are on her shop. Practice boxes never go to TikTok.
const boxes = (env) => all(env, "SELECT * FROM products WHERE status = 'live' AND is_sample = 0 ORDER BY id");

const price = (p) => (p.price_cents / 100).toFixed(2);
const words = (p) => [p.description, p.inside ? `What is inside: ${p.inside}` : '', p.who_for ? `Good for: ${p.who_for}` : ''].filter(Boolean).join('\n\n');
// A drawing is not a photo, so it is left out.
const photo = (p, origin) => (!p.image || p.image.startsWith('/art/') ? '' : `${origin}${p.image.startsWith('/') ? '' : '/img/'}${p.image}`);

// A cell that starts with = + - or @ would run as a sum in a spreadsheet, so it gets a mark in front.
export const csvCell = (value) => {
  let s = String(value ?? '');
  if (/^\s*[=+\-@]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

const HEAD = ['Product name', 'Description', 'Price (USD)', 'Seller SKU', 'Photo link', 'Ship days (fastest)', 'Ship days (slowest)', 'Ships from'];

export function tiktokCsv(list, origin) {
  const rows = list.map((p) => [p.name, words(p), price(p), p.slug, photo(p, origin), p.ship_days_min, p.ship_days_max, p.ship_from || 'US']);
  return `\uFEFF${[HEAD, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

async function page(ctx) {
  const list = await boxes(ctx.env);
  return view(ctx, { title: 'Sell on TikTok Shop', active: '/admin/tiktok', body: html`
<h1>Sell on TikTok Shop</h1>
<p>TikTok Shop is a second place to sell your boxes. Your shop does not connect to it. You add each box there yourself.</p>
<div class="card"><h2>1. Make your seller account</h2>
<p>You sign in on TikTok's own site. Your shop never asks for your TikTok password.</p>
<p><a class="btn full" href="${SELLER_CENTER}" target="_blank" rel="noopener">Open TikTok Seller Center</a></p></div>
<div class="card"><h2>2. Read the shipping rules first</h2>
<p>TikTok has rules about who ships an order and how fast. They changed in 2026. A box that ships from your supplier may not be allowed. Check in Seller Center before you list.</p></div>
<div class="card"><h2>3. Add your boxes</h2>
${list.length ? html`<p>Copy the words below into TikTok. Or download one file with all of them and copy from it.</p>
<p><a class="btn full" href="/admin/tiktok.csv" download>Download my boxes (CSV file)</a></p>
<p class="hint">TikTok has its own sheet for adding many items. This file is not that sheet. Copy from this file into theirs.</p>`
    : html`<p>You have no real box on your shop yet. Practice boxes are left out.</p><p><a class="btn full" href="/admin/products">Go to Products</a></p>`}</div>
${list.map((p) => html`<div class="card"><h2>${p.name}</h2>
<p class="muted">Price ${price(p)} dollars. Your item code: ${p.slug}.</p>
${photo(p, ctx.origin) ? '' : html`<p class="flash bad">This box has no photo yet. TikTok needs real photos of what you sell.</p>`}
<label for="tt-name-${p.id}">Name</label><textarea id="tt-name-${p.id}" rows="2" readonly>${p.name}</textarea>${copyButton(`tt-name-${p.id}`, 'Copy name')}
<label for="tt-words-${p.id}">Description</label><textarea id="tt-words-${p.id}" rows="7" readonly>${words(p)}</textarea>${copyButton(`tt-words-${p.id}`, 'Copy description')}</div>`)}` });
}

export async function tiktokRoutes(ctx) {
  const [area] = ctx.seg;
  if (ctx.req.method !== 'GET') return null;
  if (area === 'tiktok') return page(ctx);
  if (area === 'tiktok.csv') {
    return new Response(tiktokCsv(await boxes(ctx.env), ctx.origin), { headers: {
      'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="tiktok-shop.csv"',
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    } });
  }
  return null;
}
