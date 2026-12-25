import { html, raw, page } from '../lib/core.js';

// Canonical address, share card and search data. JSON-LD is a data block, so the script rule does not run it.
const metaTags = (title, { canonical, description = '', image, type = 'website', ld }) => html`<link rel="canonical" href="${canonical}">
<meta name="description" content="${description}">
<meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:type" content="${type}"><meta property="og:url" content="${canonical}">
${image ? html`<meta property="og:image" content="${image}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${image}">` : ''}
${ld ? raw(`<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`) : ''}`;

export const head = (title, { noindex, meta } = {}) => html`<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>${noindex ? html`<meta name="robots" content="noindex">` : ''}${meta ? metaTags(title, meta) : ''}
<link rel="icon" href="/art/mark.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.gstatic.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@125,600;125,800&family=DM+Sans:wght@400;500;700&family=Pinyon+Script&display=swap">
<link rel="stylesheet" href="/style.css"><script src="/app.js" defer></script>`;

const brand = (name, href) => html`<a class="brand" href="${href}"><img src="/art/mark.svg" alt="" width="28" height="28">${name}</a>`;


export function shopPage({ settings, title, body, count = 0, mode = 'test', status = 200, headers, noindex = false, meta }) {
  const s = settings;
  return page(html`<html lang="en"><head>${head(title ? `${title} | ${s.store_name}` : s.store_name, { noindex, meta })}</head><body class="shop">
${mode === 'test' ? html`<div class="testbar">TEST mode. No real money moves.</div>` : ''}
<header class="top">${brand(s.store_name, '/')}<a class="baglink" href="/bag">Bag${count ? html` <b>${count}</b>` : ''}</a></header>
<main>${body}</main>
<footer><nav><a href="/shipping-returns">Shipping &amp; returns</a><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="/contact">Contact</a></nav>
<p>${s.store_name} is run by ${s.owner_name}.</p></footer></body></html>`, { status, headers });
}

export const TABS = [['/admin', 'Home'], ['/admin/research', 'Research'], ['/admin/products', 'Products'], ['/admin/orders', 'Orders'], ['/admin/messages', 'Messages']];
export const MORE = [
  ['/admin/guide', 'Set up guide', '5 steps to your first sale'],
  ['/admin/friends', 'Friends', 'Text your friends your link'], ['/admin/reviews', 'Reviews', 'What buyers said'],
  ['/admin/ads', 'Ads', 'Make ads and see what sells'], ['/admin/drop', 'Drop list', 'Who wants a text'], ['/admin/tiktok', 'TikTok Shop', 'List your boxes there'], ['/admin/suppliers', 'Suppliers', 'Where to buy stock'], ['/admin/connections', 'Connections', 'What your shop is linked to'],
  ['/admin/money', 'Money', 'Sales, costs and profit'], ['/admin/settings', 'Settings', 'Your details, photo, passcode'],
  ['/admin/start', 'Set up', 'Step by step, at your pace'],
];

// active: the path of the tab to light up. flash: one line shown at the top after an action.
export function adminPage({ settings, title, body, active = '/admin', csrf = '', flash = '', bad = false, mode = 'test', status = 200 }) {
  const link = ([href, label]) => html`<a href="${href}"${href === active ? html` aria-current="page"` : ''}>${label}</a>`;
  return page(html`<html lang="en"><head>${head(`${title} | ${settings.store_name} admin`, { noindex: true })}</head><body class="admin">
${mode === 'test' ? html`<div class="testbar">TEST mode. No real money moves.</div>` : ''}
<header class="top">${brand(settings.store_name, '/admin')}<a class="baglink" href="/admin/more"${active === '/admin/more' ? html` aria-current="page"` : ''}>More</a></header>
<nav class="tabs" aria-label="Sections">${TABS.map(link)}<span class="side">${MORE.map(link)}</span></nav>
<main>${flash ? html`<p class="flash${bad ? ' bad' : ''}" role="status">${flash}</p>` : ''}${body}</main></body></html>`, { status });
}

// Signed-out screens (setup, login): no navigation.
export function doorPage({ settings, title, body, status = 200 }) {
  return page(html`<html lang="en"><head>${head(`${title} | ${settings.store_name} admin`, { noindex: true })}</head><body class="admin door">
<main>${brand(settings.store_name, '/')}${body}</main></body></html>`, { status });
}

export const hidden = (csrf) => html`<input type="hidden" name="csrf" value="${csrf}">`;
