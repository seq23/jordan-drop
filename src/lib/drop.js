// The new box list. People add themselves and tick a box. Nothing here sends a text.
import { one, run, now, clip } from './core.js';
import { cleanPhone, smsLink } from './friends.js';

// The words she agrees to. They are saved with her number, so keep them true.
export const consentText = (store) => `Yes, text me when ${store} has a new box. A few texts a month at most. Msg and data rates may apply. Reply STOP to stop. You do not need this to buy.`;

// Letters only, so nobody can slip a web address into a text the owner sends.
const NAME = /^[\p{L}\p{M}][\p{L}\p{M} '’-]{0,39}$/u;

export async function joinDrop(env, { name, phone, agreed, store }) {
  const who = clip(String(name || '').trim(), 40);
  const number = cleanPhone(phone);
  if (!NAME.test(who)) return { ok: false, error: 'Write your first name, letters only.' };
  if (!number) return { ok: false, error: 'Write a 10 digit US phone number.' };
  if (!agreed) return { ok: false, error: 'Tick the box so we can text you.' };
  // A number already here is left alone: a stranger cannot rename it, and a stop stays a stop.
  await run(env, 'INSERT INTO drop_list (phone, name, consent_text, created_at) VALUES (?1,?2,?3,?4) ON CONFLICT(phone) DO NOTHING',
    number, who, consentText(store), now());
  return { ok: true };
}

// The answer is the same for a number we hold and one we do not.
export async function stopDrop(env, phone) {
  const number = cleanPhone(phone);
  if (!number) return { ok: false, error: 'Write a 10 digit US phone number.' };
  await run(env, 'UPDATE drop_list SET stopped_at = ?2 WHERE phone = ?1 AND stopped_at IS NULL', number, now());
  return { ok: true };
}

export function dropText({ name, store, link }) {
  return `Hey ${String(name).split(/\s+/)[0]}! A new box just dropped at ${store}: ${link} Reply STOP to stop these.`;
}

export const dropLink = (row, { store, link }) => smsLink(row.phone, dropText({ name: row.name, store, link }));

export const dropRow = (env, id) => one(env, 'SELECT * FROM drop_list WHERE id = ?1', id);
