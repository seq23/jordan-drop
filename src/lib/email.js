// Every customer email is written to the outbox first. It is marked sent only when Resend
// says so; until Resend and her own verified domain are set up, Jordan copies the message
// (or taps the mailto: link) and sends it from her own mail app.
// Docs: resend.com/docs/api-reference/emails/send-email
// Customers can only be reached from a verified domain: resend.com/docs/knowledge-base/403-error-resend-dev-domain
import { run, now, all } from './core.js';
import { readSecret } from './security.js';

export async function emailReady(env) {
  const key = await readSecret(env, 'resend_key');
  const from = await readSecret(env, 'email_from');
  return key && from ? { key, from } : null;
}

// `from` is set only by the setup tests, which try a sender before (or without) saving it.
// `record` replaces the body in the outbox when the real one holds a one-time link.
export async function sendEmail(env, { to, subject, body, orderId = null, kind, from = null, record = body }) {
  const meta = await run(env, 'INSERT INTO outbox (order_id,kind,to_email,subject,body,created_at) VALUES (?1,?2,?3,?4,?5,?6)', orderId, kind, to || '', subject, record, now());
  const id = meta.last_row_id;
  let cfg;
  try {
    if (from) {
      const key = await readSecret(env, 'resend_key');
      cfg = key ? { key, from } : null;
    } else cfg = await emailReady(env);
  } catch { return { sent: false, id, why: 'Your Resend key could not be read. Open Set up and save it again. For now, copy this message and send it from your own email.' }; }
  if (!cfg) return { sent: false, id, why: 'Resend is not connected yet. Copy this message and send it from your own email.' };
  if (!to) return { sent: false, id, why: 'This order has no email address.' };
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { authorization: `Bearer ${cfg.key}`, 'content-type': 'application/json', 'idempotency-key': `dolled-outbox-${id}-${now()}` },
      body: JSON.stringify({ from: cfg.from, to: [to], subject, text: body }), signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 403) return { sent: false, id, why: 'Resend said no. It can only email buyers from a web address you own and have checked at resend.com/domains. Copy this message and send it from your own email.' };
    if (!res.ok || !data.id) return { sent: false, id, why: `${data.message || `Resend said ${res.status}.`} Copy this message and send it from your own email.` };
    await run(env, 'UPDATE outbox SET sent_at=?2 WHERE id=?1', id, now());
    return { sent: true, id };
  } catch {
    return { sent: false, id, why: 'Resend did not answer. Copy this message and send it from your own email.' };
  }
}

export const mailto = ({ to, subject, body }) => `mailto:${encodeURIComponent(to || '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
export const outboxFor = (env, orderId) => all(env, 'SELECT * FROM outbox WHERE order_id = ?1 ORDER BY id DESC LIMIT 10', orderId);
