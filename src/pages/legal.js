// Terms, privacy, shipping and returns, contact. Her details come from Settings; until then
// each gap is shown as a gap, never filled with an invented name or address.
import { html } from '../lib/core.js';
import { usd } from '../lib/money.js';
import { shopPage } from './layout.js';

const gap = (value, what) => value || `[${what} goes here]`;

const PAGES = {
  terms: ['Terms', (s) => html`
<p>${s.store_name} is run by ${s.owner_name}. The store is provided as-is and operated by its owner.</p>
<h2>Orders and prices</h2>
<p>Prices are in US dollars. You pay through Stripe at checkout. We ship within the United States only. If we cannot fill an order, we refund it in full.</p>
<h2>Shipping dates</h2>
<p>Each product page shows its shipping days. If an order will be later than that, we tell you the new date and you can cancel for a full refund. See <a href="/shipping-returns">shipping and returns</a>.</p>
<h2>Reviews</h2>
<p>Only a delivered order can leave a review. We post every rating, good or bad, and label friends and family of the owner.</p>
<h2>Contact</h2>
<p>${gap(s.contact_email, 'Contact email')}<br>${gap(s.business_address, 'Business mailing address')}</p>`],

  privacy: ['Privacy', (s) => html`
<p>What we collect when you order: your name, email, phone if you give it, shipping address and what you bought. Card details go straight to Stripe and never reach us. If you order on our Shopify shop, Shopify takes the payment and sends us your name, email, phone, address and what you bought.</p>
<h2>Who sees it</h2>
<p>Stripe (payment), the supplier or carrier who ships your order (name and address), and our email provider when we send you an update. If we run ads, Meta or TikTok too, as said under Ads. We do not sell your information.</p>
<h2>Cookies</h2>
<p>One for your bag. If you arrive from a link shared by a friend of the owner, one that remembers that for 90 days so your review can be labeled honestly. If you arrive from one of our ads, one that remembers which ad for 7 days. When our Meta ads are set up, Meta's pixel may set its own cookies.</p>
<h2>Ads</h2>
<p>When our Meta ads are set up, our shop pages load Meta's pixel, a small tool that counts visits. After you pay on this shop, we may send Meta or TikTok the order total, your browser type and a scrambled copy of your email and phone number, so we can see which ads sell. If your browser sends the Global Privacy Control signal, we do not load the pixel and we send them nothing about your order.</p>
<h2>Friends and family links</h2>
<p>The owner may save a name and phone number to text someone she knows from her own phone. The store never texts anyone by itself. Ask and the entry is deleted.</p>
<h2>New box texts</h2>
<p>If you join the list, we keep your first name, phone number, the words you agreed to and the date. The owner texts you from her own phone when there is a new box. We do not sell or share your number. Reply STOP or use the <a href="/drop">take me off form</a>, and we stop. We keep the number marked as stopped so it is not texted again. Ask and we delete it.</p>
<h2>Deleting your information</h2>
<p>Write to ${gap(s.contact_email, 'Contact email')} and we delete it, except what tax and payment law require us to keep.</p>`],

  'shipping-returns': ['Shipping and returns', (s) => html`
<h2>Shipping</h2>
<p>We ship within the United States. ${Number(s.shipping_cents) > 0 ? `Shipping is ${usd(Number(s.shipping_cents))} per order, free over ${usd(Number(s.free_shipping_over_cents))}.` : 'Shipping is free.'} Each product page shows how many days it takes.</p>
<h2>If it is running late</h2>
<p>We send you the new date before the old one passes. You can cancel for a full refund. If the delay is long or the new date is unknown and you do not say yes to waiting, we cancel and refund you.</p>
<h2>Returns</h2>
<p>Send it back within 14 days of delivery for a refund. Write to ${gap(s.contact_email, 'Contact email')} with your order number and we will tell you where to send it.</p>
<p>Arrived broken or wrong? Tell us and we replace it or refund you.</p>`],

  contact: ['Contact', (s) => html`
<p>Questions about an order? Include your order number.</p>
<div class="card"><p><b>Email</b><br>${s.contact_email ? html`<a href="mailto:${s.contact_email}">${s.contact_email}</a>` : gap('', 'Contact email')}</p>
<p><b>Mail</b><br>${gap(s.business_address, 'Business mailing address')}</p></div>`],
};

export const LEGAL_PATHS = Object.keys(PAGES);

export function legal({ settings, name, origin, mode, count }) {
  const [title, body] = PAGES[name];
  return shopPage({ settings, title, mode, count, meta: { canonical: `${origin}/${name}`, description: `${title} for ${settings.store_name}.`, image: `${origin}/art/share.png` }, body: html`<h1>${title}</h1>${body(settings)}` });
}
