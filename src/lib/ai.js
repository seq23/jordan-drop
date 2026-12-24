// The writing helper. Her own Claude key first, then the free Cloudflare model. Never guesses: both down is "no".
import { readSecret } from './security.js';

export const CLAUDE_MODEL = 'claude-sonnet-5-6';
export const FREE_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

export async function claude(key, { system, prompt, maxTokens = 2000 }) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: CLAUDE_MODEL, max_tokens: maxTokens, system, output_config: { effort: 'low' }, messages: [{ role: 'user', content: prompt }] }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, why: data?.error?.message || `Claude answered ${res.status}` };
  if (data.stop_reason === 'refusal' || data.stop_reason === 'max_tokens') return { ok: false, why: 'Claude did not finish the answer.' };
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  return text ? { ok: true, text } : { ok: false, why: 'Claude sent an empty answer.' };
}

async function free(env, { system, prompt, maxTokens = 1500, schema }) {
  try {
    const out = await env.AI.run(FREE_MODEL, {
      messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
      max_tokens: maxTokens,
      ...(schema ? { response_format: { type: 'json_schema', json_schema: schema } } : {}),
    });
    const r = out?.response;
    const text = typeof r === 'string' ? r.trim() : r ? JSON.stringify(r) : '';
    return text ? { ok: true, text } : { ok: false, why: 'The free helper sent an empty answer.' };
  } catch (err) {
    console.log('free model failed', String(err?.message || err));
    return { ok: false, why: 'The free helper is busy.' };
  }
}

// Models sometimes wrap JSON in words or fences. Take the outermost object; anything else is a failure.
export function readJson(text) {
  const from = text.indexOf('{');
  const to = text.lastIndexOf('}');
  if (from < 0 || to <= from) return null;
  try { return JSON.parse(text.slice(from, to + 1)); } catch { return null; }
}

export async function ai(env, req) {
  let key = '';
  try { key = await readSecret(env, 'claude_key'); } catch { /* unreadable key: use the free helper */ }
  const tries = [];
  if (key) tries.push(['Claude', () => claude(key, { ...req, prompt: req.schema ? `${req.prompt}\n\nAnswer with JSON only, shaped like this schema: ${JSON.stringify(req.schema)}` : req.prompt })]);
  if (env.AI) tries.push(['the free helper', () => free(env, req)]);
  let why = 'No writing helper is set up.';
  for (const [who, run] of tries) {
    let r;
    try { r = await run(); } catch (err) { r = { ok: false, why: String(err?.message || err) }; }
    if (r.ok && !req.schema) return { ok: true, who, text: r.text };
    const data = r.ok ? readJson(r.text) : null;
    if (data) return { ok: true, who, data };
    why = r.why || 'The helper sent something we could not read.';
  }
  return { ok: false, why };
}
