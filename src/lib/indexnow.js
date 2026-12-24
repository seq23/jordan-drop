// Tells Bing and other search engines that a page changed (https://www.indexnow.org/documentation).
// OFF while the shop is hidden from search: it runs only when SHOW_IN_SEARCH is "yes".
import { getSetting, run } from './core.js';
import { randomHex } from './security.js';

export const searchOn = (env) => env.SHOW_IN_SEARCH === 'yes';

// The key is made once. Search engines read it back from /<key>.txt to check the shop is ours.
export async function indexNowKey(env) {
  let key = await getSetting(env, 'indexnow_key');
  if (!key) {
    await run(env, 'INSERT INTO settings (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO NOTHING', 'indexnow_key', randomHex(16));
    key = await getSetting(env, 'indexnow_key');
  }
  return key;
}

// A search engine being down must never stop her saving a page, so a failure is logged and nothing more.
export async function pingIndexNow(env, origin, paths) {
  if (!searchOn(env)) return { sent: false };
  try {
    const key = await indexNowKey(env);
    const res = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: new URL(origin).host, key, keyLocation: `${origin}/${key}.txt`, urlList: paths.map((p) => origin + p) }),
      signal: AbortSignal.timeout(8000),
    });
    const sent = res.status === 200 || res.status === 202;
    if (!sent) console.error('indexnow refused', res.status);
    return { sent, status: res.status };
  } catch (e) {
    console.error('indexnow failed', e?.message);
    return { sent: false };
  }
}
