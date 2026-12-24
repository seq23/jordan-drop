// Product ideas, their score, and the honest product page. The score is plain sums, not the model's opinion.
import { ai } from './ai.js';
import { marginPct } from './money.js';
import { clip } from './core.js';

export const SLOW_DAYS = 10;

// 40 for money left over, 30 for fast shipping, 20 for a small crowd, 10 for low rule risk.
export function score({ price_cents, cost_cents, ship_days, saturation, compliance }) {
  const margin = Math.max(0, Math.min(40, Math.round(marginPct(price_cents, cost_cents) * 0.6)));
  const ship = ship_days <= 5 ? 30 : ship_days <= SLOW_DAYS ? 18 : 0;
  const crowd = saturation === 'low' ? 20 : saturation === 'medium' ? 10 : 0;
  const rules = compliance === 'ok' ? 10 : compliance === 'check' ? 4 : 0;
  const total = margin + ship + crowd + rules;
  return compliance === 'risk' ? Math.min(total, 30) : total;
}

// The panel's launch picks. Costs are estimates to check with the supplier before ordering.
export const STARTERS = [
  { name: 'The Outside box', search_term: 'claw clip satin bonnet press on nails gift set', cost_cents: 1900, price_cents: 5900, ship_days: 5, saturation: 'medium', compliance: 'check', why: 'One box for a night out. It makes a good gift.' },
  { name: 'The Pull Up set', search_term: 'claw clip compact mirror set', cost_cents: 600, price_cents: 2200, ship_days: 5, saturation: 'medium', compliance: 'ok', why: 'Low price, easy first buy.' },
  { name: 'The Main Event box', search_term: 'mini shoulder bag jewelry set gift', cost_cents: 4200, price_cents: 11900, ship_days: 6, saturation: 'low', compliance: 'check', why: 'A birthday box. Few shops bundle it this way.' },
];

const IDEA_SCHEMA = {
  type: 'object',
  properties: { ideas: { type: 'array', items: { type: 'object', properties: {
    name: { type: 'string' }, search_term: { type: 'string' }, cost_usd: { type: 'number' }, price_usd: { type: 'number' },
    us_ship_days: { type: 'integer' }, saturation: { type: 'string', enum: ['low', 'medium', 'high'] },
    compliance: { type: 'string', enum: ['ok', 'check', 'risk'] }, why: { type: 'string' },
  }, required: ['name', 'search_term', 'cost_usd', 'price_usd', 'us_ship_days', 'saturation', 'compliance', 'why'] } } },
  required: ['ideas'],
};

const RESEARCH_RULES = `You help a small US online shop that sells night-out beauty and accessory bundles for women 18 to 30.
Suggest products and bundles that ship from a US warehouse when possible, priced 25 to 59 US dollars.
Never suggest: eye-area cosmetics, private-label cosmetics, supplements, weight loss, electronics with batteries, knock-offs of a brand, anything a child would use.
compliance is "ok" for plain accessories, "check" for anything that touches skin, hair or nails, "risk" for anything with a safety or trademark problem.
You cannot see live sales. Costs, prices, ship days and crowding are your best guess. Write "why" in short words a 6th grader reads, under 20 words. Do not invent sales numbers.`;

const cents = (n) => (Number.isFinite(n) && n > 0 && n < 10000 ? Math.round(n * 100) : 0);

export function cleanIdea(raw) {
  const idea = {
    name: clip(String(raw?.name || '').trim(), 80),
    search_term: clip(String(raw?.search_term || raw?.name || '').trim(), 100),
    cost_cents: cents(Number(raw?.cost_usd)),
    price_cents: cents(Number(raw?.price_usd)),
    ship_days: Math.min(60, Math.max(1, Math.round(Number(raw?.us_ship_days)) || 30)),
    saturation: ['low', 'medium', 'high'].includes(raw?.saturation) ? raw.saturation : 'high',
    compliance: ['ok', 'check', 'risk'].includes(raw?.compliance) ? raw.compliance : 'check',
    why: clip(String(raw?.why || '').trim(), 200),
  };
  return idea.name && idea.cost_cents && idea.price_cents ? idea : null;
}

export async function findIdeas(env, topic) {
  const r = await ai(env, { system: RESEARCH_RULES, prompt: `Give 5 ideas for: ${clip(topic, 200) || 'a night out'}`, schema: IDEA_SCHEMA });
  if (!r.ok) return r;
  const ideas = (Array.isArray(r.data.ideas) ? r.data.ideas : []).map(cleanIdea).filter(Boolean).slice(0, 6);
  return ideas.length ? { ok: true, who: r.who, ideas } : { ok: false, why: 'The helper sent no ideas we could use.' };
}

const PAGE_SCHEMA = {
  type: 'object',
  properties: { tagline: { type: 'string' }, description: { type: 'string' }, who_for: { type: 'string' } },
  required: ['tagline', 'description', 'who_for'],
};

const PAGE_RULES = `Write a short, warm, honest product page for a small online shop, in the voice of the young woman who runs it.
Use only the facts given. Never invent materials, sizes, reviews, ratings, sales numbers, scarcity, deadlines, health or beauty results, or where it is made.
Do not say you tested or wore it. Reading level: 6th grade. tagline under 70 characters. description under 500 characters. who_for one sentence.`;

export async function writePage(env, p) {
  const facts = `Name: ${p.name}\nWhat is inside:\n${p.inside}\nPrice: $${(p.price_cents / 100).toFixed(2)}\nShips from: ${p.ship_from}, ${p.ship_days_min} to ${p.ship_days_max} days\nShades or sizes: ${p.skin_notes || 'not given'}`;
  const r = await ai(env, { system: PAGE_RULES, prompt: facts, schema: PAGE_SCHEMA });
  if (!r.ok) return r;
  const page = { tagline: clip(String(r.data.tagline || '').trim(), 100), description: clip(String(r.data.description || '').trim(), 900), who_for: clip(String(r.data.who_for || '').trim(), 250) };
  return page.description ? { ok: true, who: r.who, page } : { ok: false, why: 'The helper sent an empty page.' };
}

// Her buyer's private details never go to a model: links, emails, phones and address lines become tags and come back after.
export function redact(text, order) {
  const secrets = [];
  const hide = (value) => { const tag = `[[${secrets.length}]]`; secrets.push(value); return tag; };
  let clean = String(text).replace(/https?:\/\/\S+/g, hide);
  if (order) {
    // The stored address is plain lines, the last one "City, ST 12345": hide each line, then the zip and city alone.
    const lines = String(order.address || '').split('\n').map((l) => l.trim());
    const [, city, zip] = /^(.*), [A-Z]{2} (\d{5}(?:-\d{4})?)$/.exec(lines.at(-1) || '') || [];
    const full = String(order.name || '').trim();
    const rest = full.split(/\s+/).slice(1).join(' ');
    for (const value of [order.email, order.phone, ...lines, zip, city, rest]) {
      if (value && String(value).length > 1) clean = clean.split(String(value)).join(hide(String(value)));
    }
  }
  clean = clean.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, hide).replace(/\+?\d[\d ().-]{7,}\d/g, hide);
  return { clean, restore: (out) => out.replace(/\[\[(\d+)\]\]/g, (m, n) => secrets[Number(n)] ?? ''), tags: secrets.length };
}

export async function fitMessage(env, { body, order, ask }) {
  const { clean, restore, tags } = redact(body, order);
  const r = await ai(env, {
    system: 'You edit a short business message. Keep every fact, date, amount and every [[number]] tag exactly. Add no new promise, discount, deadline or fact. Keep it warm and short, 6th grade reading level. Answer with the message only.',
    prompt: `${ask ? `What to change: ${clip(ask, 300)}\n\n` : ''}Message:\n${clean}`,
  });
  if (!r.ok) return r;
  for (let i = 0; i < tags; i++) if (clean.includes(`[[${i}]]`) && !r.text.includes(`[[${i}]]`)) return { ok: false, why: 'The new version lost a detail, so we kept yours.' };
  return { ok: true, who: r.who, text: restore(r.text) };
}
