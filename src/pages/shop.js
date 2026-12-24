// The storefront Jordan's shoppers see. Everything here is server-rendered; no made-up
// reviews, ratings, scarcity or discounts anywhere.
import { html, raw, page, fmtDate, lines } from '../lib/core.js';
import { consentText } from '../lib/drop.js';
import { usd } from '../lib/money.js';
import { summary, searchSummary, isFriend } from '../lib/reviews.js';
import { shopPage, head } from './layout.js';
import { dueBy, cancelBy, mustCancel, missedNewDate, SHIPPABLE } from '../lib/orders.js';

const days = (p) => `${p.ship_days_min}-${p.ship_days_max} days`;
const shipLine = (p) => `Ships from ${p.ship_from || 'US'}, ${days(p)}`;
const img = (src) => (src && src.startsWith('/') ? src : src ? `/img/${src}` : '/art/main.svg');
const drawn = (src) => !src || src.startsWith('/art/');
const stars = (n) => '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n));
export const shareImage = (origin, p) => origin + (p?.share_image ? `/img/${p.share_image}` : p?.is_sample ? `/art/share-${p.slug}.png` : p && !drawn(p.image) ? img(p.image) : '/art/share.png');

export function home({ settings, products, origin, mode, count }) {
  const lo = products.length ? Math.min(...products.map((p) => p.ship_days_min)) : 2;
  const hi = products.length ? Math.max(...products.map((p) => p.ship_days_max)) : 5;
  const title = `Night-out kits picked by ${settings.owner_name}`;
  const description = `Hair and accessory kits for a night out, picked by ${settings.owner_name}. Ships from the US in ${lo}-${hi} days.`;
  return shopPage({ settings, title, count, mode, meta: { canonical: origin + '/', description, image: shareImage(origin) }, body: html`
<section class="hero">
<img src="${settings.owner_photo ? `/img/${settings.owner_photo}` : '/art/photo.svg'}" alt="${settings.owner_photo ? settings.owner_name : ''}" width="420" height="420">
<h1>Your night-out kit, picked by ${settings.owner_name}. Here in ${lo}-${hi} days.</h1>
${products.length && products.every((p) => p.is_sample) ? html`<p>These are sample kits. The real ones are coming soon.</p>` : ''}
<a class="btn full" href="#kits">Shop the kits</a>
</section>
<section class="kits" id="kits">${products.length ? products.map((p) => html`
<a class="kit card" href="/p/${p.slug}"><img src="${img(p.image)}" alt="" width="112" height="112">
<span><b>${p.name}</b><br><span class="price">${usd(p.price_cents)}</span><br><span class="muted">${shipLine(p)}</span></span></a>`)
    : html`<p class="card">The first kit is coming soon.</p>`}</section>
<p><a class="btn quiet full" href="/drop">Text me when a new box drops</a></p>` });
}

const reviewList = (reviews) => {
  if (!reviews.length) return html`<p>Be the first to review.</p><p class="muted small">Only people who bought this can review it, after it arrives.</p>`;
  const s = summary(reviews);
  return html`<p><span class="stars" aria-hidden="true">${stars(s.average)}</span> ${s.average} out of 5 from ${s.count} ${s.count === 1 ? 'review' : 'reviews'}</p>
${reviews.map((r) => html`<article class="card"><p><span class="stars" aria-label="${r.rating} out of 5 stars">${stars(r.rating)}</span></p>
${isFriend(r) ? html`<p><span class="tag">Friend of the owner</span></p>` : ''}
<p>${r.body}</p><p class="muted small">${r.name} · Verified purchase · ${fmtDate(r.created_at)}${r.test ? ' · TEST' : ''}</p></article>`)}`;
};

export function productLd({ origin, settings, p, reviews }) {
  const s = searchSummary(reviews);
  const url = `${origin}/p/${p.slug}`;
  return {
    '@context': 'https://schema.org', '@type': 'Product', name: p.name, description: p.description || p.tagline, url, image: shareImage(origin, p),
    brand: { '@type': 'Brand', name: settings.store_name },
    offers: { '@type': 'Offer', url, price: (p.price_cents / 100).toFixed(2), priceCurrency: 'USD', availability: p.in_stock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock' },
    ...(s.count ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: s.average, reviewCount: s.count, bestRating: 5, worstRating: 1 } } : {}),
  };
}

export function product({ settings, p, reviews, origin, mode, count, preview = false }) {
  return shopPage({
    settings, title: p.name, count, mode, noindex: preview,
    meta: { canonical: `${origin}/p/${p.slug}`, description: p.tagline || p.description.slice(0, 150), image: shareImage(origin, p), type: 'product', ld: preview ? null : productLd({ origin, settings, p, reviews }) },
    body: html`
${preview ? html`<p class="flash">Preview. Shoppers cannot see this until you publish.</p>` : ''}
<article class="product">
<figure class="shot"><img src="${img(p.image)}" alt="${p.name}" width="420" height="420">
${drawn(p.image) ? html`<figcaption>Drawing, not a photo</figcaption>` : p.image_is_supplier ? html`<figcaption>Supplier photo</figcaption>` : ''}</figure>
<div class="details">
<h1>${p.name}</h1>
<p class="spread"><span class="price">${usd(p.price_cents)}</span> <span>${shipLine(p)}</span></p>
<p>${p.tagline}</p>
<p>Easy returns: send it back within 14 days of delivery. <a href="/shipping-returns">Full returns policy</a></p>
${p.in_stock ? html`<form method="post" action="/bag/add"><input type="hidden" name="id" value="${p.id}"><button class="full"${preview ? raw(' disabled') : ''}>Add to bag</button></form>`
      : html`<p class="card">Sold out for now.</p>`}
${p.description ? html`<p>${p.description}</p>` : ''}
${p.inside ? html`<h2>What is inside</h2><ul class="inside">${lines(p.inside).map((l) => html`<li>${l}</li>`)}</ul>` : ''}
${p.who_for ? html`<h2>Who it is for</h2><p>${p.who_for}</p>` : ''}
${p.skin_notes ? html`<h2>Shades and skin tones</h2><p>${p.skin_notes}</p>` : ''}
<h2>Reviews</h2>${reviewList(reviews)}
</div>
</article>` });
}

const totals = (bag) => html`<div class="totals card"><div><span>Items</span><span>${usd(bag.subtotal)}</span></div>
<div><span>Shipping</span><span>${bag.shipping ? usd(bag.shipping) : 'Free'}</span></div>
<div><b>Total</b><b>${usd(bag.total)}</b></div></div>`;

export function bag({ settings, priced, origin, mode, count, error = '', status = 200 }) {
  const slow = priced.lines.length ? Math.max(...priced.lines.map((l) => l.ship_days_max)) : 0;
  return shopPage({ settings, title: 'Your bag', count, mode, noindex: true, status, meta: { canonical: origin + '/bag' }, body: html`
<h1>Your bag</h1>
${error ? html`<p class="flash bad" role="alert">${error}</p>` : ''}
${priced.lines.length ? html`
${priced.lines.map((l) => html`<form class="line" method="post" action="/bag/update"><input type="hidden" name="id" value="${l.id}">
<div><b>${l.name}</b><br><span class="muted">${usd(l.price_cents)} each, ${l.ship_days_min}-${l.ship_days_max} days</span></div>
<div class="row"><label class="sr" for="q${l.id}">How many</label><select id="q${l.id}" name="qty">${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => html`<option value="${n}"${n === l.qty ? raw(' selected') : ''}>${n === 0 ? 'Remove' : n}</option>`)}</select><button class="quiet">Update</button></div></form>`)}
${totals(priced)}
<p>Arrives in about ${slow} days, from the US. Any sales tax and your address are handled on the next page.</p>
<form method="post" action="/checkout"><button class="full">Check out</button></form>
<p class="muted small">You pay on Stripe's secure page. By ordering you accept the <a href="/terms">terms</a> and <a href="/privacy">privacy policy</a>.</p>`
    : html`<p class="card">Your bag is empty.</p><a class="btn full" href="/">Shop the kits</a>`}` });
}

export function thanks({ settings, order, origin, mode }) {
  const paid = !!order?.paid_at;
  return shopPage({ settings, title: paid ? 'Thank you' : 'Checking your payment', mode, noindex: true, meta: { canonical: origin + '/thanks' }, body: paid ? html`
<h1>Thank you. Your order is in.</h1>
<p>It should reach you by ${fmtDate(dueBy(order))}.</p>
<p><a class="btn full" href="/order/${order.id}?t=${order.token}">See your order</a></p>
<p class="muted small">Keep that page: it is where your order status lives.</p>`
    : html`<h1>We have not seen your payment yet</h1>
<p>If you paid, give it a minute and reload this page. If you did not finish, your bag is still here.</p>
<a class="btn full" href="/bag">Back to your bag</a>` });
}

const STATUS = { new: 'Order received', sent: 'Being packed', shipped: 'On the way', delivered: 'Delivered', refunded: 'Refunded', canceled: 'Canceled' };

export function orderStatus({ settings, order, origin, mode, flash = '', reviewable = false }) {
  const items = JSON.parse(order.items);
  const open = SHIPPABLE.includes(order.status);
  const delayed = open && !!order.delay_notice_at;
  return shopPage({ settings, title: `Order ${order.id}`, mode, noindex: true, meta: { canonical: `${origin}/order` }, body: html`
<h1>${STATUS[order.status] || 'Order'}</h1>
${flash ? html`<p class="flash">${flash}</p>` : ''}
<p>Order ${order.id}</p>
<ul class="inside">${items.map((l) => html`<li>${l.qty} x ${l.name}</li>`)}</ul>
<p>Total paid ${usd(order.total_cents)}</p>
${order.status === 'refunded' || order.status === 'canceled' ? '' : order.status === 'delivered' ? '' : html`<p>Expected by <b>${fmtDate(dueBy(order))}</b>.</p>`}
${order.tracking ? html`<p>Tracking number: ${order.tracking}</p>` : ''}
${delayed ? html`<div class="card"><p>Your order is running late. The new date is ${fmtDate(order.revised_by)}.</p>
${order.delay_reply === 'cancel' || mustCancel(order) ? html`<p>This order will be canceled and refunded in full.</p>` : missedNewDate(order) ? html`
<p>That date has passed. You can cancel now for a full refund.</p>
<form method="post" action="/order/${order.id}" class="row"><input type="hidden" name="t" value="${order.token}"><button class="quiet" name="reply" value="cancel">Cancel and refund</button></form>` : html`
<p>${order.delay_reply === 'keep' ? 'You chose to keep the order. You can still cancel before it ships.' : order.delay_needs_consent ? `If we do not hear from you by ${fmtDate(cancelBy(order))}, we cancel the order and refund you in full.` : 'If we do not hear from you, we ship by the new date. You can cancel any time before it ships.'}</p>
<form method="post" action="/order/${order.id}" class="row"><input type="hidden" name="t" value="${order.token}">
${order.delay_reply === 'keep' ? '' : html`<button name="reply" value="keep">Keep my order</button>`}<button class="quiet" name="reply" value="cancel">Cancel and refund</button></form>`}</div>` : ''}
${reviewable ? html`<p><a class="btn full" href="/review/${order.token}">Leave a review</a></p>` : ''}
<p>Questions? <a href="/contact">Contact us</a>.</p>` });
}

export function review({ settings, order, done, origin, mode, error = '', open }) {
  const items = JSON.parse(order.items);
  const todo = items.filter((l) => !done.has(l.id));
  return shopPage({ settings, title: 'Your review', mode, noindex: true, status: error ? 400 : 200, meta: { canonical: origin + '/review' }, body: html`
<h1>Tell us what you really think</h1>
${error ? html`<p class="flash bad" role="alert">${error}</p>` : ''}
${!open ? html`<p class="card">Reviews open once your order is delivered. Come back with this same link.</p>`
    : !todo.length ? html`<p class="card">Thank you. Your review is on the product page.</p><a class="btn full" href="/">Back to the shop</a>`
      : html`<p>Good or bad, every review is posted.</p>${todo.map((l) => html`<form class="card" method="post" action="/review/${order.token}">
<input type="hidden" name="product_id" value="${l.id}">
<h2>${l.name}</h2>
<label for="r${l.id}">Stars</label><select id="r${l.id}" name="rating" required><option value="">Pick one</option>${[5, 4, 3, 2, 1].map((n) => html`<option value="${n}">${n} ${n === 1 ? 'star' : 'stars'}</option>`)}</select>
<label for="n${l.id}">First name (shown with your review)</label><input id="n${l.id}" name="name" maxlength="40" required>
<label for="b${l.id}">Your review</label><textarea id="b${l.id}" name="body" rows="4" maxlength="1000" required></textarea>
<label class="check"><input type="checkbox" name="friend" value="1"> I am a friend or family of the owner (your review will say so)</label>
<button class="full">Post my review</button></form>`)}`}` });
}

export function drop({ settings, origin, mode, count, note = '', error = '', status = 200 }) {
  return shopPage({ settings, title: 'New box texts', mode, count, status, meta: { canonical: origin + '/drop', description: `Get a text when ${settings.store_name} has a new box.` }, body: html`
<h1>Get a text when a new box drops</h1>
${error ? html`<p class="flash bad" role="alert">${error}</p>` : ''}
${note ? html`<p class="flash" role="status">${note}</p>` : ''}
<form class="card" method="post" action="/drop">
<label for="dname">First name</label><input id="dname" name="name" maxlength="40" autocomplete="given-name" required>
<label for="dphone">Phone number</label><input id="dphone" name="phone" type="tel" inputmode="tel" maxlength="30" autocomplete="tel" required>
<label class="check"><input type="checkbox" name="agree" value="1" required> ${consentText(settings.store_name)}</label>
<p class="small"><a href="/privacy">How we keep your number</a></p>
<button class="full">Text me</button></form>
<details class="card"><summary>Take my number off</summary>
<form method="post" action="/drop/stop"><label for="dstop">Phone number</label><input id="dstop" name="phone" type="tel" inputmode="tel" maxlength="30" required>
<p><button class="quiet full">Take me off</button></p></form></details>` });
}

export function links({ settings, products, origin, mode }) {
  return page(html`<html lang="en"><head>${head(`${settings.store_name} links`, { meta: { canonical: origin + '/links', description: `Every ${settings.store_name} link in one place.`, image: shareImage(origin) } })}</head><body class="shop door">
<main class="hero">
<img src="${settings.owner_photo ? `/img/${settings.owner_photo}` : '/art/photo.svg'}" alt="" width="420" height="420">
<h1>${settings.store_name}</h1><p>Night-out kits picked by ${settings.owner_name}.</p>
<p><a class="btn full" href="/">Shop the kits</a></p>
<p><a class="btn quiet full" href="/drop">Text me about new boxes</a></p>
${products.map((p) => html`<p><a class="btn quiet full" href="/p/${p.slug}">${p.name} · ${usd(p.price_cents)}</a></p>`)}
<p><a href="/shipping-returns">Shipping &amp; returns</a> · <a href="/contact">Contact</a></p>
</main></body></html>`);
}

export function notFound({ settings, mode, status = 404, title = 'That page is not here', text = 'It may have moved.' }) {
  return shopPage({ settings, title, mode, status, noindex: true, body: html`<h1>${title}</h1><p>${text}</p><a class="btn full" href="/">Shop the kits</a>` });
}
