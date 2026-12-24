// Every message the store can send or Jordan can copy. Plain words, no urgency, no incentives for reviews.
import { fmtDate } from './core.js';
import { usd as money } from './money.js';

const first = (name) => String(name || '').trim().split(/\s+/)[0] || 'there';

// ctx: { store, owner, contact, order?, link?, product?, supplier?, items? }
export const TEMPLATES = [
  { id: 'order-confirmed', tab: 'customers', title: 'Order confirmed', needs: 'order',
    subject: (c) => `Your ${c.store} order is in`,
    body: (c) => `Hi ${c.first},\n\nThank you for your order of ${c.items} (${c.total}). It ships from the US and should reach you by ${c.due}.\n\nSee your order here: ${c.link}\n\n${c.owner}` },
  { id: 'shipped', tab: 'customers', title: 'It shipped', needs: 'order',
    subject: (c) => `Your ${c.store} order shipped`,
    body: (c) => `Hi ${c.first},\n\n${c.items} is on the way.${c.tracking ? ` Tracking: ${c.tracking}.` : ''}\n\nOrder page: ${c.link}\n\n${c.owner}` },
  { id: 'delay', tab: 'customers', title: 'Delay notice (with cancel option)', needs: 'order',
    subject: (c) => `A new ship date for your ${c.store} order`,
    body: (c) => `Hi ${c.first},\n\nI am sorry: your order of ${c.items} is running late. The new date is ${c.due}.\n\nYou can keep the order, or cancel it for a full refund of ${c.total}. Choose here: ${c.link}\n\n${c.needsConsent ? `If I do not hear from you by ${c.promised}, I will cancel it and refund you in full.` : 'If I do not hear from you, I will ship it by the new date. You can still cancel before it ships.'}\n\n${c.owner}` },
  { id: 'where', tab: 'customers', title: 'Where is my order?', needs: 'order',
    subject: (c) => `About your ${c.store} order`,
    body: (c) => `Hi ${c.first},\n\nThanks for checking. ${c.statusLine}${c.tracking ? ` Tracking: ${c.tracking}.` : ''}\n\nYou can see it any time here: ${c.link}\n\n${c.owner}` },
  { id: 'refunded', tab: 'customers', title: 'Refund done', needs: 'order',
    subject: (c) => `Your ${c.store} refund`,
    body: (c) => `Hi ${c.first},\n\nI refunded ${c.total} for ${c.items}. Your bank usually shows it in 5 to 10 business days.\n\n${c.owner}` },
  { id: 'review-ask', tab: 'customers', title: 'Ask for a review', needs: 'order',
    subject: (c) => `How is your ${c.store} order?`,
    body: (c) => `Hi ${c.first},\n\nI hope you love ${c.items}. If you have a minute, tell me what you really think, good or bad. It goes on the product page: ${c.reviewLink}\n\n${c.owner}` },
  { id: 'sample', tab: 'suppliers', title: 'Ask for a sample',
    subject: (c) => `Sample request: ${c.product}`,
    body: (c) => `Hi,\n\nI run ${c.store}, a small US shop. I would like to order one sample of ${c.product} before I list it.\n\nCan you send the sample price, shipping cost to the US, how many days it takes, and real photos of the item?\n\nThank you,\n${c.owner}` },
  { id: 'wholesale', tab: 'suppliers', title: 'Ask for a wholesale price',
    subject: (c) => `Wholesale price for ${c.product}`,
    body: (c) => `Hi,\n\nI run ${c.store}. What is your price for ${c.product} at 10, 25 and 100 units, shipped from a US warehouse if you have one? What is your minimum order, and how long does shipping take?\n\nThank you,\n${c.owner}` },
  { id: 'chase', tab: 'suppliers', title: 'Chase a late shipment', needs: 'order',
    subject: (c) => `Late: order ${c.ref}`,
    body: (c) => `Hi,\n\nOrder ${c.ref} (${c.items}) has not shipped and my buyer was promised ${c.due}. Please send the tracking number today, or tell me the real ship date so I can let the buyer know.\n\nThank you,\n${c.owner}` },
  { id: 'damaged', tab: 'suppliers', title: 'Damaged item claim', needs: 'order',
    subject: (c) => `Damaged item: order ${c.ref}`,
    body: (c) => `Hi,\n\nMy buyer received a damaged item from order ${c.ref} (${c.items}). I can send photos. Please send a replacement or refund the item.\n\nThank you,\n${c.owner}` },
  { id: 'gifted', tab: 'creators', title: 'Gifted collab ask',
    subject: (c) => `Want to try ${c.product}?`,
    body: (c) => `Hi! I love your videos. I run ${c.store} and I would like to send you ${c.product}, free, to try. No script and no promise to post.\n\nIf you do post it, please say it was gifted (#gifted or "gifted by ${c.store}") so your followers know. The FTC requires it.\n\nWant it?\n${c.owner}` },
  { id: 'affiliate', tab: 'creators', title: 'Affiliate invite',
    subject: (c) => `Earn with ${c.store}`,
    body: (c) => `Hi! I run ${c.store}. Would you like to earn on every sale you send me? I pay a share of each order from your link, once a month.\n\nAny post with your link needs to say you earn from it (#ad or "I earn from this link").\n\nInterested?\n${c.owner}` },
];

const STATUS_LINE = { new: 'I have your order and I am getting it out.', sent: 'It is with my warehouse and ships soon.', shipped: 'It has shipped.', delivered: 'It shows as delivered.', refunded: 'It was refunded.', canceled: 'It was canceled.' };

export function context({ settings, origin, order, product }) {
  const c = { store: settings.store_name, owner: settings.owner_name, contact: settings.contact_email, product: product || '[product name]', ref: '[order number]', items: '[items]', total: '[total]', due: '[date]', link: origin + '/', reviewLink: origin + '/', first: 'there', statusLine: '', tracking: '' };
  if (!order) return c;
  const lines = JSON.parse(order.items);
  return Object.assign(c, {
    first: first(order.name), ref: order.supplier_ref || `#${order.id}`, items: lines.map((l) => (l.qty > 1 ? `${l.qty} x ${l.name}` : l.name)).join(', '),
    total: money(order.total_cents), due: fmtDate(order.revised_by || order.promised_by), promised: fmtDate(order.delay_deadline || order.promised_by),
    test: !!order.test,
    link: `${origin}/order/${order.id}?t=${order.token}`, reviewLink: `${origin}/review/${order.token}`,
    tracking: order.tracking || '', needsConsent: !!order.delay_needs_consent, statusLine: STATUS_LINE[order.status] || '',
    product: product || lines[0]?.name || c.product,
  });
}

export function fill(id, ctx) {
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) return null;
  // A test order's message says so before anything else: no one should read it as a real sale.
  const mark = ctx.test ? { subject: 'TEST: ', body: 'TEST ORDER. No real money was charged.\n\n' } : { subject: '', body: '' };
  return { id, title: t.title, subject: mark.subject + t.subject(ctx), body: mark.body + t.body(ctx) };
}
