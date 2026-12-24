// Her new box list: who asked for a text, and a filled-in text to send from her own phone.
import { html, all, one, run, now, fmtDate } from '../lib/core.js';
import { dropLink, dropRow } from '../lib/drop.js';
import { view, go, post, field, copyButton } from './common.js';

async function dropPage(ctx) {
  const { env, origin, settings } = ctx;
  const rows = await all(env, 'SELECT * FROM drop_list ORDER BY stopped_at IS NOT NULL, id DESC LIMIT 500');
  const newest = await one(env, "SELECT slug FROM products WHERE status='live' AND is_sample=0 ORDER BY id DESC LIMIT 1");
  const link = newest ? `${origin}/p/${newest.slug}` : `${origin}/`;
  const on = rows.filter((r) => !r.stopped_at);
  return view(ctx, { title: 'Drop list', active: '/admin/drop', body: html`
<h1>New box texts</h1>
<p>People who asked for a text when a new box drops. You send each text from your own phone. This app never sends texts.</p>
<div class="card"><p>Put this link in your bio</p><input id="drop-link" readonly value="${origin}/drop"><p>${copyButton('drop-link', 'Copy link')}</p></div>
<p><b>${on.length}</b> ${on.length === 1 ? 'person is' : 'people are'} on the list.</p>
${rows.length ? '' : html`<p class="card">Nobody yet. Share the link above.</p>`}
${rows.map((r) => html`<div class="card"><div class="spread"><h2>${r.name}</h2><span class="muted">${r.phone}</span></div>
<p class="muted small">Joined ${fmtDate(r.created_at)}</p>
${r.stopped_at ? html`<p><span class="pill">Stopped ${fmtDate(r.stopped_at)}. Do not text.</span></p>`
    : html`<p><a class="btn full" href="${dropLink(r, { store: settings.store_name, link })}">Text ${r.name}</a></p>`}
<div class="row">${r.stopped_at ? post(ctx, '/admin/drop/start', 'They asked to come back', { fields: { id: r.id }, link: true })
    : post(ctx, '/admin/drop/stop', 'They said stop', { fields: { id: r.id }, link: true })}${post(ctx, '/admin/drop/remove', 'Delete', { fields: { id: r.id }, link: true })}</div></div>`)}
<p class="hint">If someone texts back STOP, tap "They said stop" the same day. Text between 9 in the morning and 8 at night.</p>` });
}

export async function dropRoutes(ctx) {
  const { req, env, seg } = ctx;
  if (seg[0] !== 'drop') return null;
  const action = seg[1];
  if (req.method !== 'POST') return action ? null : dropPage(ctx);
  const row = await dropRow(env, Number(field(ctx, 'id')) || 0);
  if (!row) return go('/admin/drop');
  if (action === 'stop') await run(env, 'UPDATE drop_list SET stopped_at = ?2 WHERE id = ?1 AND stopped_at IS NULL', row.id, now());
  else if (action === 'start') await run(env, 'UPDATE drop_list SET stopped_at = NULL WHERE id = ?1', row.id);
  else if (action === 'remove') await run(env, 'DELETE FROM drop_list WHERE id = ?1', row.id);
  else return null;
  return go('/admin/drop', action === 'remove' ? 'removed' : 'saved');
}
