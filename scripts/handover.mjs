#!/usr/bin/env node
// Hands the shop over to its owner: takes out what the builder left while trying it.
// Dry run unless --wipe. The local database unless --remote. Steps: docs/handover.md.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { LINK_LIFE, sha256, randomHex } from '../src/lib/security.js';

const DATABASE = 'jordan-drop';
const OWN_SECRETS = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'];
const inList = (names) => `k IN (${names.map((n) => `'${n}'`).join(', ')})`;
const SETTINGS = `(${inList(['passcode_hash', 'owner_email', 'shopify_sync', 'shopify_page', 'shopify_since',
  'whop_club', 'whop_sync', 'whop_page', 'whop_since', 'whop_hook', 'stripe_webhook_id', 'checkout_health'])} OR k LIKE 'ok\\_%' ESCAPE '\\')`;
const LINKED = "shopify_id IS NOT NULL OR shopify_variant_id IS NOT NULL OR whop_id <> '' OR whop_variant_id <> '' OR whop_url <> '' OR whop_file <> ''";
// Orders with test = 0 are real money: the run stops before this list if there is even one,
// and every line below also leaves them and what hangs off them alone.
const NOT_REAL = 'order_id IS NULL OR order_id NOT IN (SELECT id FROM orders WHERE test = 0)';
const del = (label, table, where = '1 = 1') => ({ label, count: `SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, wipe: `DELETE FROM ${table} WHERE ${where}` });

export const ALWAYS = [
  del('practice reviews', 'reviews', NOT_REAL),
  del('emails written during practice', 'outbox', NOT_REAL),
  del('practice orders', 'orders', 'test = 1'),
  del('connected accounts and keys', 'secrets'),
  del('signed-in devices', 'sessions'),
  del('sign-in attempt counts', 'rate_limits'),
  del('setup and reset links', 'links'),
  del('ads', 'ad_runs'),
  del('ad drafts', 'ad_packs'),
  del('passcode, login email and connection settings', 'settings', SETTINGS),
  {
    label: 'products still linked to a Shopify or Whop account',
    count: `SELECT COUNT(*) AS n FROM products WHERE ${LINKED}`,
    wipe: `UPDATE products SET shopify_id = NULL, shopify_variant_id = NULL, whop_id = '', whop_variant_id = '', whop_url = '', whop_file = '' WHERE ${LINKED}`,
  },
];
export const ALSO = {
  friends: del('friends and their numbers', 'friends'),
  'drop-list': del('drop list numbers', 'drop_list'),
  expenses: del('expenses', 'expenses'),
  details: del('shop email, mailing address, state and photo', 'settings', inList(['contact_email', 'business_address', 'business_state', 'owner_photo', 'step_box'])),
};

export function readArgs(argv) {
  const flags = { wipe: false, remote: false, link: false, url: '', also: [], mine: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--wipe' || a === '--remote' || a === '--link') flags[a.slice(2)] = true;
    else if (a === '--url') flags.url = String(argv[++i] || '').replace(/\/+$/, '');
    else if (a === '--my-sign-in') flags.mine = String(argv[++i] || '').trim().toLowerCase();
    else if (a === '--also') flags.also = String(argv[++i] || '').split(',').filter(Boolean);
    else throw new Error(`Unknown option ${a}`);
  }
  const wrong = flags.also.filter((n) => !Object.hasOwn(ALSO, n));
  if (wrong.length) throw new Error(`--also does not know ${wrong.join(', ')}. It takes: ${Object.keys(ALSO).join(', ')}`);
  if (flags.link && !/^https:\/\/[^/\s]+$/.test(flags.url)) throw new Error('--link needs --url https://<the shop address>');
  return flags;
}

const countOf = async (query, sql) => {
  const n = Number((await query(sql))?.[0]?.n);
  if (!Number.isInteger(n)) throw new Error('The database did not answer with a count');
  return n;
};

// Returns the exit code. A failed read or write throws: it is never reported as done.
export async function handover(flags, { query, secrets, out, time = Date.now }) {
  const real = await countOf(query, 'SELECT COUNT(*) AS n FROM orders WHERE test = 0');
  if (flags.wipe && real) {
    out(`STOPPED: this shop has ${real} real order${real === 1 ? '' : 's'}. Nothing was removed.`);
    return 2;
  }
  // These two protect the owner of the live shop. The local copy has no owner, so a link made there never locks it.
  if (flags.wipe && flags.remote) {
    const issued = await countOf(query, "SELECT COUNT(*) AS n FROM settings WHERE k = 'handover_link_issued'");
    // Older handovers did not leave a marker, so a pending setup link also counts as one.
    const pending = await countOf(query, `SELECT COUNT(*) AS n FROM links WHERE kind = 'setup' AND expires_at > ${time()}`);
    if (issued || pending) {
      out('STOPPED: a handover link already exists. Nothing was removed.');
      return 2;
    }
    // A saved sign-in email is the owner's unless the person running this names it as their own.
    const rows = await query("SELECT v FROM settings WHERE k = 'owner_email'");
    if (!Array.isArray(rows)) throw new Error('The database did not answer with the sign-in email');
    const saved = String(rows[0]?.v || '').trim().toLowerCase();
    if (saved && saved !== flags.mine) {
      out('STOPPED: a sign-in email is saved and may be the owner\'s. Nothing was removed.');
      out('If it is the one you signed in with while trying the shop, and no setup link has gone to the owner, add --my-sign-in <that email>.');
      return 2;
    }
  }
  const lines = [...ALWAYS, ...flags.also.map((n) => ALSO[n])];
  out(`${flags.remote ? 'LIVE shop' : 'Local copy'}: ${flags.wipe ? 'removing' : 'dry run, nothing is removed'}. Real orders: ${real}.`);
  for (const line of lines) {
    const n = await countOf(query, line.count);
    if (flags.wipe && n) await query(line.wipe);
    out(`  ${line.label}: ${n}`);
  }
  if (flags.wipe) {
    const left = [];
    for (const line of lines) if (await countOf(query, line.count)) left.push(line.label);
    if (left.length) {
      out(`NOT FINISHED, still there: ${left.join('; ')}. Run it again.`);
      return 1;
    }
  }
  if (flags.remote) {
    // The Worker's own secrets live in Cloudflare, not in the database.
    const have = await secrets.list();
    const theirs = OWN_SECRETS.filter((n) => have.includes(n));
    out(`  Stripe secrets on the Worker: ${theirs.length ? theirs.join(', ') : 'none'}`);
    if (flags.wipe) {
      for (const name of theirs) await secrets.remove(name);
      const still = (await secrets.list()).filter((n) => OWN_SECRETS.includes(n));
      if (still.length) {
        out(`NOT FINISHED, still on the Worker: ${still.join(', ')}. Run it again.`);
        return 1;
      }
      // Safe to change now: the table it locks was emptied above.
      await secrets.put('ENCRYPTION_KEY', randomHex(32));
      out('  New ENCRYPTION_KEY set.');
    }
  }
  if (flags.link) {
    const made = await countOf(query, "SELECT COUNT(*) AS n FROM settings WHERE k = 'passcode_hash' AND v <> ''");
    const kind = made ? 'reset' : 'setup';
    const token = randomHex(32);
    // Record the handover before issuing a link. The marker survives link use and replacement.
    await query("INSERT OR IGNORE INTO settings (k, v) VALUES ('handover_link_issued', '1')");
    await query(`INSERT INTO links (token_hash, kind, expires_at) VALUES ('${await sha256(token)}', '${kind}', ${time() + LINK_LIFE[kind]})`);
    out(`${kind === 'setup' ? 'Setup link, works until her passcode is made' : 'Reset link, works once, for 1 hour'}. Send it to the owner only:`);
    out(`${flags.url}/admin/${kind}?key=${token}`);
  }
  if (!flags.wipe) out('Nothing was removed.');
  return 0;
}

export function wrangler(remote, run = (args, input) => execFileSync('npx', ['wrangler', ...args], { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] })) {
  return {
    async query(sql) {
      const [answer] = JSON.parse(run(['d1', 'execute', DATABASE, remote ? '--remote' : '--local', '--json', '--command', sql]));
      if (!answer?.success) throw new Error('The database refused a command');
      return answer.results;
    },
    secrets: {
      async list() { return JSON.parse(run(['secret', 'list'])).map((s) => s.name); },
      async remove(name) { run(['secret', 'delete', name], 'y\n'); },
      // The value goes in on stdin, so it is never on a command line.
      async put(name, value) { run(['secret', 'put', name], value); },
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    const flags = readArgs(process.argv.slice(2));
    process.exitCode = await handover(flags, { ...wrangler(flags.remote), out: (line) => console.log(line) });
  } catch (err) {
    console.error(`STOPPED: ${err.message}. Do not treat the shop as handed over.`);
    process.exitCode = 1;
  }
}
