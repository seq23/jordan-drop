// Texts to her own friends. The shop writes them; her phone sends them. Nothing here sends anything.
import { ai } from './ai.js';
import { clip } from './core.js';

export const CLOSER = 'no pressure, just wanted you to see it first';
export const MAX_TEXT = 300;

export function cleanPhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return '';
}

// One friend per line: a name, then her number.
export function parseList(text) {
  const friends = [];
  const bad = [];
  for (const line of String(text || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 100)) {
    const m = line.match(/^(.*?)[\s,:;-]*(\+?[\d(][\d\s().-]{8,})$/);
    const name = clip((m?.[1] || '').trim(), 40);
    const phone = cleanPhone(m?.[2]);
    if (name && phone) friends.push({ name, phone });
    else bad.push(line);
  }
  return { friends, bad };
}

const firstName = (name) => String(name).trim().split(/\s+/)[0];

// The greeting, the link and the last line are fixed in code. The model writes only the middle, and it is
// thrown away if it brings a link, a number or too many characters.
export function buildText(name, middle, link) {
  const fallback = 'I just opened my little shop and made night-out kits.';
  const line = String(middle || '').replace(/\s+/g, ' ').replace(/^["']|["']$/g, '').trim();
  const make = (body) => `Hey ${firstName(name)}! ${body} ${link} ${CLOSER}`;
  const ok = line && !/https?:|www\.|\.com\b|\d/i.test(line) && make(line).length <= MAX_TEXT;
  return make(ok ? line : fallback);
}

export async function draftText(env, { name, link, products }) {
  const r = await ai(env, {
    system: `You write one or two casual sentences a young woman texts a friend about her new little online shop. Use only the facts given.
No greeting, no sign-off, no link, no numbers, no prices, no discounts, no deadline, no "selling out", no asking for a review. Under 140 characters. Answer with the sentences only.`,
    prompt: `Her friend's first name: ${firstName(name)}\nShe sells: ${products.map((p) => p.name).join(', ') || 'night-out kits'}`,
    maxTokens: 1200,
  });
  return buildText(name, r.ok ? r.text : '', link);
}

// iPhone and Android both read this shape.
export const smsLink = (phone, message) => `sms:${phone}?&body=${encodeURIComponent(message)}`;
