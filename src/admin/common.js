// Shared pieces for the admin screens.
import { html, raw, redirect, all, getSetting, DAY } from '../lib/core.js';
import { adminPage, hidden } from '../pages/layout.js';
import { stripeKey, keyMode } from '../lib/stripe.js';
import { secretHint, randomHex } from '../lib/security.js';
import { emailReady, mailto } from '../lib/email.js';
import { smsLink } from '../lib/friends.js';
import { isLate, mustCancel } from '../lib/orders.js';

// Messages shown after a save. The address carries only the key, so a link cannot put words on her screen.
export const FLASH = {
  saved: 'Saved.', added: 'Added. It is a draft until you publish it.', live: 'It is on your shop now.',
  hidden: 'Taken off your shop.', sent: 'Marked as sent to your supplier.', shipped: 'Marked as shipped.',
  delivered: 'Marked as delivered. Your buyer can now leave a review.', emailed: 'Email sent.',
  removed: 'Removed.', texted: 'Marked as texted.', friend: 'Marked as a friend. Her review now says so.',
  done: 'Nice. That step is done.', connected: 'Saved. Press Test to check it.', forgot: 'Removed.',
  refunded: 'Money sent back.', delayed: 'New date saved. Now send her the message below.',
  welcome: 'You are in. Start with your setup list.', passcode: 'Passcode changed.',
};

export const go = (path, key) => redirect(key ? `${path}${path.includes('?') ? '&' : '?'}m=${key}` : path);

export async function modeOf(env) {
  try {
    const key = await stripeKey(env);
    return key ? keyMode(key) : 'test';
  } catch {
    return 'test';
  }
}

export function view(ctx, { title, active, body, flash, bad, status }) {
  return adminPage({
    settings: ctx.settings, title, body, active, csrf: ctx.session.csrf, mode: ctx.mode, status,
    flash: flash ?? (FLASH[ctx.url.searchParams.get('m')] || ''), bad,
  });
}

// One button that posts. The token stops other sites pressing it for her.
export const post = (ctx, action, label, { fields = {}, quiet = false, full = false, link = false } = {}) => html`<form method="post" action="${action}">${hidden(ctx.session.csrf)}${Object.entries(fields).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}<button class="${link ? 'link' : [quiet ? 'quiet' : '', full ? 'full' : ''].join(' ').trim()}">${label}</button></form>`;

export const copyButton = (id, label = 'Copy') => html`<button type="button" class="quiet" data-copy="${id}">${label}</button>`;

export const field = (ctx, key) => String(ctx.form?.get(key) ?? '').trim();

// Test orders stop counting once real money is on.
export const counted = (ctx, orders) => (ctx.mode === 'live' ? orders.filter((o) => !o.test) : orders);

export const dayKey = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

export const STATUS_WORDS = { new: 'Paid. Send it to your supplier', sent: 'With your supplier', shipped: 'On the way', delivered: 'Delivered', refunded: 'Refunded', canceled: 'Canceled', pending: 'Not paid' };

export const needsHer = (o, at) => ['new', 'sent'].includes(o.status) && (isLate(o, at) || o.delay_reply === 'cancel' || mustCancel(o, at));

// The setup list. "done" is read from what is really saved, never from a box she ticks, except the two marked manual.
export async function setupSteps(ctx) {
  const { env, settings, origin } = ctx;
  const [stripe, hook, resend, from, claude] = await Promise.all(['stripe_secret', 'stripe_webhook', 'resend_key', 'email_from', 'claude_key'].map((n) => secretHint(env, n)));
  const products = await all(env, "SELECT id FROM products WHERE status='live' AND is_sample=0 LIMIT 1");
  const texted = await all(env, 'SELECT id FROM friends WHERE texted_at IS NOT NULL LIMIT 1');
  const tested = await getSetting(env, 'step_box');
  return [
    { id: 'details', title: 'Add your shop email and mailing address', done: !!(settings.contact_email && settings.business_address),
      why: 'Buyers need a way to reach you. It shows on your Contact page.', to: ['/admin/settings', 'Add my details'] },
    { id: 'stripe', title: 'Connect Stripe so you can get paid', done: !!(stripe || env.STRIPE_SECRET_KEY),
      why: 'Stripe takes the card and sends the money to your bank. It keeps about 3% of each sale plus 30 cents.',
      how: ['Make a free Stripe account.', 'Open the keys page. Copy the "Secret key".', 'Paste it on your Connections page.'],
      links: [['https://dashboard.stripe.com/register', 'Make a Stripe account'], ['https://dashboard.stripe.com/test/apikeys', 'Open the keys page']], to: ['/admin/connections#stripe', 'Paste my key'] },
    { id: 'webhook', title: 'Let Stripe tell your shop about each order', done: !!(hook || env.STRIPE_WEBHOOK_SECRET),
      why: 'This way an order shows up even if the buyer closes her phone early.',
      how: ['Open the webhooks page and press "Add destination".', `Paste this web address: ${origin}/stripe/webhook`, 'Choose the event "checkout.session.completed" and "checkout.session.async_payment_succeeded".', 'Copy the "Signing secret" and paste it on your Connections page.'],
      links: [['https://dashboard.stripe.com/test/webhooks', 'Open the webhooks page']], to: ['/admin/connections#stripe', 'Paste the signing secret'] },
    { id: 'product', title: 'Publish your first real product', done: !!products.length,
      why: 'The kits on your shop now are samples. Pick one from Research or edit a sample and make it yours.', to: ['/admin/research', 'Find a product'] },
    { id: 'box', title: 'Order one box to yourself and check it', done: !!tested, manual: true,
      why: 'See what your buyer gets. Check how long it takes and take your own photos.',
      links: [['https://cjdropshipping.com', 'CJ Dropshipping'], ['https://www.amazon.com', 'Amazon']] },
    { id: 'email', title: 'Turn on automatic emails (you can skip this)', done: !!(resend && from), optional: true,
      why: 'Without it, your shop writes each email and you send it from your own phone. With it, emails send by themselves. It needs a web address you own, about $10 a year.',
      how: ['Buy a web address.', 'Make a free Resend account.', 'Add your web address under "Domains" and follow their steps.', 'Make an API key and paste it on your Connections page.'],
      links: [['https://domains.cloudflare.com', 'Buy a web address'], ['https://resend.com/signup', 'Make a Resend account'], ['https://resend.com/domains', 'Add your domain'], ['https://resend.com/api-keys', 'Get the key']], to: ['/admin/connections#email', 'Paste my key'] },
    { id: 'claude', title: 'Add your own Claude key (you can skip this)', done: !!claude, optional: true,
      why: 'A free helper already writes for you. Claude writes better. Claude charges you a small amount each time, so add a spending limit.',
      links: [['https://platform.claude.com/settings/keys', 'Get a Claude key'], ['https://platform.claude.com/settings/limits', 'Set a spending limit']], to: ['/admin/connections#claude', 'Paste my key'] },
    { id: 'friends', title: 'Text 3 friends your link', done: !!texted.length,
      why: 'Your first buyers are people who know you.', to: ['/admin/friends', 'Write the texts'] },
  ];
}

export const weekAgo = (at) => at - 7 * DAY;

// One message she can change, then email, open in her mail app, text, or copy. Nothing sends by itself.
export async function messageBox(ctx, { id, msg, order, open = false }) {
  const ready = await emailReady(ctx.env);
  const boxId = `msg-${id}${order ? `-${order.id}` : ''}`;
  return html`<details class="card"${open ? raw(' open') : ''}><summary>${msg.title}</summary>
<form method="post" action="/admin/messages/send">${hidden(ctx.session.csrf)}
<input type="hidden" name="template" value="${id}"><input type="hidden" name="order" value="${order?.id ?? ''}">
<label for="${boxId}-s">Subject</label><input id="${boxId}-s" name="subject" value="${msg.subject}">
<label for="${boxId}">Message</label><textarea id="${boxId}" name="body" rows="9">${msg.body}</textarea>
<p class="row">${copyButton(boxId)}
<button class="quiet" name="do" value="fit">Make it fit better</button>
${order?.email && ready ? html`<button name="do" value="email">Email it to her</button>` : ''}</p></form>
<p class="row">${order?.email && msg.tab === 'customers' ? html`<a class="btn quiet" href="${mailto({ to: order.email, subject: msg.subject, body: msg.body })}">Open in my email</a>` : ''}
${order?.phone && msg.tab === 'customers' ? html`<a class="btn quiet" href="${smsLink(order.phone, msg.body)}">Text it to her</a>` : ''}</p></details>`;
}

// Her photos only. The type is read from the file itself, not from what the phone says it is.
export async function saveImage(env, file) {
  if (!file || typeof file === 'string' || !file.size) return { ok: true, key: '' };
  if (file.size > 5 * 1024 * 1024) return { ok: false, why: 'That photo is too big. Use one under 5 MB.' };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const head = Array.from(bytes.slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
  const kind = head.startsWith('ffd8ff') ? ['jpg', 'image/jpeg']
    : head.startsWith('89504e470d0a1a0a') ? ['png', 'image/png']
    : head.startsWith('52494646') && head.slice(16) === '57454250' ? ['webp', 'image/webp'] : null;
  if (!kind) return { ok: false, why: 'Use a JPG, PNG or WebP photo.' };
  const key = `${randomHex(12)}.${kind[0]}`;
  await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: kind[1] } });
  return { ok: true, key };
}
