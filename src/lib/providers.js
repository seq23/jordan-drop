// The accounts Jordan connects, in the order she should do them. Each one has plain steps,
// the provider's own pages, the cost and a live check. A step is "Done" only when that
// check came back with the provider's own answer; anything else (bad key, no answer,
// a reply we do not understand) leaves it "Not yet".
// Every word here is read by Jordan: keep it at a 6th grade level (test/reading.test.js).
// Prices and pages were read on Dec 24, 2026 from each provider's own site.
import { getSetting, setSetting, ask } from './core.js';
import { saveSecret, readSecret, secretHint, forgetSecret } from './security.js';
import { stripeCall, keyMode } from './stripe.js';
import { claude } from './ai.js';
import { sendEmail } from './email.js';
import { door, gql, listen, resetSync } from './shopify.js';
import { VERSION as WHOP_VERSION, listenWhop, unlistenWhop, resetWhopSync } from './whop.js';

export const EVENTS = ['checkout.session.completed', 'checkout.session.async_payment_succeeded'];
export const CHECKED = 'Dec 24, 2026';

const SHOPIFY_NEEDS = ['write_products', 'write_publications', 'read_orders', 'write_merchant_managed_fulfillment_orders'];
const yes = (say) => ({ ok: true, say });
const no = (say) => ({ ok: false, say });

function refused(name, status) {
  if (status === 429) return no(`${name} is busy. Wait 5 minutes, then press Test.`);
  if (status === 0 || status >= 500) return no(`We could not reach ${name}. Try Test again in a few minutes.`);
  return no(`${name} did not take that key. Make a new one and paste it here.`);
}

// Stripe can make the order link itself, so she never has to copy a second secret.
// A link this shop made before (same address) is removed first, or Stripe would call twice.
export async function makeWebhook(env, key, origin) {
  const url = `${origin}/stripe/webhook`;
  if (!url.startsWith('https://')) return false;
  const list = await stripeCall(env, 'GET', '/webhook_endpoints?limit=100', null, { key });
  if (!list.ok) return false;
  const body = { url, enabled_events: Object.fromEntries(EVENTS.map((e, i) => [i, e])) };
  const made = await stripeCall(env, 'POST', '/webhook_endpoints', body, { key });
  if (!made.ok || !made.data?.secret) return false;
  await saveSecret(env, 'stripe_webhook', made.data.secret);
  // Remembered so that removing or changing her key can take this link away again.
  await setSetting(env, 'stripe_webhook_id', made.data.id);
  for (const old of list.data.data || []) {
    if (old.url === url && old.id !== made.data.id) await stripeCall(env, 'DELETE', `/webhook_endpoints/${encodeURIComponent(old.id)}`, null, { key });
  }
  return true;
}

// Takes away the order link this shop made. Call it while the old key is still saved.
// False means a link may still be sitting in a Stripe account.
export async function dropWebhook(env, newKey) {
  const id = await getSetting(env, 'stripe_webhook_id');
  // No id of ours, but a signing secret is saved: she made that link by hand.
  if (!id) return !(await secretHint(env, 'stripe_webhook'));
  let key = '';
  try { key = await readSecret(env, 'stripe_secret'); } catch { key = ''; }
  const path = `/webhook_endpoints/${encodeURIComponent(id)}`;
  const first = key ? await stripeCall(env, 'DELETE', path, null, { key }) : null;
  // Only the key that made the link can say it is already gone (another account says 404 too).
  let gone = !!first && (first.ok || first.status === 404);
  if (!gone && newKey && newKey !== key) gone = (await stripeCall(env, 'DELETE', path, null, { key: newKey })).ok;
  await setSetting(env, 'stripe_webhook_id', '');
  return gone;
}

const LINK_LEFT = 'The old order link may still be in Stripe. Delete it at dashboard.stripe.com/webhooks.';

// The shop's own practice secret only counts while the practice key is the one in use: once her
// key is saved, only a link made in her account tells the shop when someone pays.
export const hookOn = async (env) => !!((await secretHint(env, 'stripe_webhook'))
  || (env.STRIPE_WEBHOOK_SECRET && !(await secretHint(env, 'stripe_secret'))));

export const STEPS = [
  {
    id: 'stripe', name: 'Stripe', title: 'Stripe: get paid',
    why: 'Stripe takes the card and sends the money to your bank.',
    cost: 'Free to make. Stripe keeps about 2.9% of each sale plus 30 cents.',
    links: [['https://dashboard.stripe.com/register', 'Make a Stripe account'], ['https://dashboard.stripe.com/apikeys', 'Open my keys page']],
    how: ['Press "Make a Stripe account". Use your email.', 'Stripe asks who you are and for your bank. Finish that. It turns on real money.', 'Open your keys page. Press "Create secret key".', 'Copy the key right away. Stripe shows it only once.', 'Paste it below. We set up the order link for you.'],
    see: 'A key that starts with sk_live_. Do not copy the one called "Publishable key".',
    fields: [{ name: 'stripe_secret', label: 'Secret key (starts with sk_)', kind: 'secret', pattern: /^(sk|rk)_(test|live)_[A-Za-z0-9]{8,}$/, wrong: 'That does not look like a Stripe secret key. It starts with sk_.' }],
    checkFirst: true,
    async test(env, v) {
      const r = await stripeCall(env, 'GET', '/balance', null, { key: v.stripe_secret });
      if (!r.ok || typeof r.data?.livemode !== 'boolean') return refused('Stripe', r.status);
      return yes(r.data.livemode ? 'Stripe works. Real money is now on.' : 'Stripe works. This is a practice key, so no real money moves.');
    },
    async after(env, v, { origin }) {
      // The old link secret belongs to the old account or mode.
      await forgetSecret(env, 'stripe_webhook');
      const linked = await makeWebhook(env, v.stripe_secret, origin);
      return linked ? yes('The order link is set up too.') : no('Now set up the order link by hand, below.');
    },
  },
  {
    id: 'claude', name: 'Claude', title: 'Claude: better writing', optional: true,
    why: 'A free helper already writes for you. Claude writes better.',
    cost: 'You pay a little for each use. Add a few dollars and set a monthly limit first.',
    links: [['https://platform.claude.com/', 'Make a Claude account'], ['https://platform.claude.com/keys/api-keys', 'Keys page'], ['https://platform.claude.com/spending/billing', 'Add money'], ['https://platform.claude.com/spending/spend-limits', 'Set a limit']],
    how: ['Make an account.', 'Add money on the billing page.', 'Set a "Monthly spend limit", like 10 dollars. Press "Set limit".', 'On the keys page, press "Create key". Copy it right away.', 'Paste it below.'],
    see: 'A box that shows your new key one time. It starts with sk-ant-.',
    fields: [{ name: 'claude_key', label: 'Claude key (starts with sk-ant-)', kind: 'secret', pattern: /^sk-ant-[A-Za-z0-9_-]{8,}$/, wrong: 'That does not look like a Claude key. It starts with sk-ant-.' }],
    async test(env, v) {
      const r = await claude(v.claude_key, { system: 'Answer with one word.', prompt: 'Say ready.', maxTokens: 200 });
      return r.ok ? yes('Claude works.') : no('Claude did not work. Check you added money, then make a new key and paste it here.');
    },
  },
  {
    id: 'resend', name: 'Resend', title: 'Resend: send emails',
    why: 'With this, order emails send by themselves. Without it, you send each one from your own phone.',
    cost: 'Free for 3,000 emails a month (100 a day). Then 20 dollars a month.',
    links: [['https://resend.com/signup', 'Make a Resend account'], ['https://resend.com/api-keys', 'Keys page']],
    how: ['Sign up with the same email as your shop email.', 'Open the keys page. Press "Create API Key".', 'For "Permission" pick "Sending access". Press "Add".', 'Copy the key right away. Paste it below.'],
    see: 'A box that shows your new key one time. It starts with re_.',
    fields: [{ name: 'resend_key', label: 'Resend key (starts with re_)', kind: 'secret', pattern: /^re_[A-Za-z0-9_]{8,}$/, wrong: 'That does not look like a Resend key. It starts with re_.' }],
    note: 'Until you add your own web address in the next step, Resend only emails you. Buyer emails stay as copy and send.',
    async test(env, v, { settings }) {
      if (!settings.contact_email) return no('Add your shop email under Settings first. The test email goes there.');
      const r = await sendEmail(env, { from: 'onboarding@resend.dev', to: settings.contact_email, subject: 'TEST from your shop', body: 'This is a TEST. Your Resend key works.', kind: 'test' });
      return r.sent ? yes(`Sent. Look in ${settings.contact_email}.`) : no('It did not send. Use the same email for Resend and your shop, or make a new key and paste it here.');
    },
  },
  {
    id: 'domain', name: 'your web address', title: 'Your own web address', optional: true,
    why: 'It lets your shop email buyers from your own name. It also looks real.',
    cost: 'About 11 dollars a year for a .com, at Cloudflare.',
    links: [['https://domains.cloudflare.com/', 'Buy a web address'], ['https://resend.com/domains', 'Add it to Resend']],
    how: ['Buy your name at Cloudflare. Check your email and say yes.', 'On the Resend domains page, press "Add Domain" and type your web address.', 'Press "Sign in to Cloudflare". It adds the settings for you.', 'Wait until Resend says "Verified". It takes a few minutes, sometimes a day or three.', 'Type the email you want to send from below, like hello@yourname.com.'],
    see: 'Your web address in a list with a green "Verified" mark.',
    fields: [{ name: 'email_from', label: 'Send from (an email at your web address)', kind: 'text', placeholder: 'DOLLED <hello@yourname.com>', pattern: /^([^<>]*<[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>|[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)$/, wrong: 'Write the "send from" email like hello@yourname.com.' }],
    async test(env, v, { settings }) {
      if (!(await secretHint(env, 'resend_key'))) return no('Do the Resend step first. Then come back here.');
      if (!settings.contact_email) return no('Add your shop email under Settings first. The test email goes there.');
      const r = await sendEmail(env, { from: v.email_from, to: settings.contact_email, subject: 'TEST from your shop', body: 'This is a TEST. Your shop can email buyers.', kind: 'test' });
      return r.sent ? yes(`Sent. Look in ${settings.contact_email}.`) : no('It did not send. Check Resend says "Verified" for your web address, then press Test.');
    },
  },
  {
    id: 'cj', name: 'CJ', title: 'CJ Dropshipping: your supplier', optional: true,
    why: 'CJ keeps the stock and can ship it to your buyer.',
    cost: 'Free to join. You pay for each item and its shipping.',
    links: [['https://cjdropshipping.com', 'Make a CJ account'], ['https://www.cjdropshipping.com/my.html#/authorize/API', 'CJ key page']],
    how: ['Make a free CJ account.', 'In the left menu, press "Apps", then "Install App". Under "Others", add "API".', 'Open the CJ key page. Press "Add API".', 'Give it any name. For "Type" pick "API Key". Press "Confirm".', 'Press the copy icon next to the key. Paste it below.'],
    see: 'A list with one row that says "API Key" and "Activated". The key is hidden, so use the copy icon.',
    fields: [{ name: 'cj_key', label: 'CJ key', kind: 'secret', pattern: /^[^\s<>"]{10,300}$/, wrong: 'That does not look like a CJ key. Copy it with the copy icon.' }],
    note: 'For now your shop only sends CJ a TEST order, from a practice order. It never places a real one.',
    async test(env, v) {
      const r = await ask('https://developers.cjdropshipping.com/api2.0/v1/authentication/getAccessToken', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiKey: v.cj_key }) });
      return r.status === 200 && r.data?.result === true && r.data?.data?.accessToken ? yes('CJ works.') : refused('CJ', r.status);
    },
  },
  {
    id: 'meta', name: 'Meta', title: 'Meta: ads on Instagram and Facebook', optional: true,
    why: 'This lets you run ads and see which ads make sales.',
    cost: 'Free to set up. You only pay for ads you turn on.',
    links: [['https://business.facebook.com', 'Make a business account'], ['https://business.facebook.com/events_manager2', 'Events Manager'], ['https://developers.facebook.com/apps', 'Make an app'], ['https://business.facebook.com/settings/system-users', 'System users page'], ['https://business.facebook.com/settings/pages', 'Your Facebook Pages']],
    how: ['Make a business account. Add an ad account. Copy its number.', 'Make a Facebook Page for your shop if you have none. Copy its page number from the "About" part of the Page.', 'In Events Manager, press "Connect data", pick "Web", then "Create pixel". Copy the pixel number.', 'On the app page, press "Create app" and follow the steps.', 'On the system users page, add a user with the "Admin" role. Press "Add assets" and give it your ad account, pixel, and Page.', 'Press "Generate new token". Pick your app. Check "ads_management", "business_management", "pages_manage_ads", "pages_show_list", and "pages_read_engagement". Copy the key.', 'Paste all four below.'],
    see: 'A long box of letters and numbers that shows one time. The other three numbers are only digits.',
    fields: [
      { name: 'meta_token', label: 'Meta key (Meta calls it "access token")', kind: 'secret', pattern: /^[A-Za-z0-9_-]{20,600}$/, wrong: 'That does not look like a Meta key. Copy the whole long box.' },
      { name: 'meta_ad_account', label: 'Ad account number', kind: 'text', pattern: /^(act_)?\d{5,20}$/, wrong: 'The ad account number is only digits.' },
      { name: 'meta_pixel', label: 'Pixel number', kind: 'text', pattern: /^\d{5,20}$/, wrong: 'The pixel number is only digits.' },
      { name: 'meta_page', label: 'Facebook Page number', kind: 'text', pattern: /^\d{5,20}$/, wrong: 'The Page number is only digits.' },
    ],
    note: 'Your shop only makes ads that are turned off. Meta checks new apps before they can run live ads. This can take days or weeks, so start early.',
    async test(env, v) {
      const t = encodeURIComponent(v.meta_token);
      const account = await ask(`https://graph.facebook.com/v27.0/act_${v.meta_ad_account.replace(/^act_/, '')}?fields=name,account_status&access_token=${t}`);
      if (account.status !== 200 || !account.data?.id) return refused('Meta', account.status);
      const pixel = await ask(`https://graph.facebook.com/v27.0/${v.meta_pixel}?fields=name&access_token=${t}`);
      if (pixel.status !== 200 || !pixel.data?.id) return no('Meta took your key but not your pixel number. Copy it again from Events Manager.');
      const page = await ask(`https://graph.facebook.com/v27.0/${v.meta_page}?fields=name&access_token=${t}`);
      if (page.status !== 200 || !page.data?.id) return no('Meta took your key but not your Page number. Check that your key can use the Page.');
      return yes('Meta works.');
    },
  },
  {
    id: 'tiktok', name: 'TikTok', title: 'TikTok: ads on TikTok', optional: true,
    why: 'This lets you run TikTok ads and see which ads make sales.',
    cost: 'Free to set up. You only pay for ads you turn on.',
    links: [['https://ads.tiktok.com/resources/help/article/create-tiktok-ads-manager-account', 'Make an ads account'], ['https://business-api.tiktok.com/portal', 'Make an app']],
    how: ['Make a TikTok Ads Manager account.', 'In Ads Manager, open "Tools", then "Events". Make a web pixel. Copy its ID.', 'On the app page, press "Become a developer", then make an app. Check the boxes for ads and events.', 'Wait for TikTok to say yes. This can take a few days.', 'Say yes to your own app with your ads account. Copy the key and the advertiser ID.', 'Paste all three below.'],
    see: 'A long key, an advertiser ID made of digits, and a pixel ID made of capital letters and digits.',
    fields: [
      { name: 'tiktok_token', label: 'TikTok key (TikTok calls it "access token")', kind: 'secret', pattern: /^[A-Za-z0-9_-]{16,300}$/, wrong: 'That does not look like a TikTok key. Copy the whole key.' },
      { name: 'tiktok_advertiser', label: 'Advertiser ID', kind: 'text', pattern: /^\d{5,30}$/, wrong: 'The advertiser ID is only digits.' },
      { name: 'tiktok_pixel', label: 'Pixel ID', kind: 'text', pattern: /^[A-Za-z0-9]{10,40}$/, wrong: 'The pixel ID is only letters and digits.' },
    ],
    note: 'Your shop only makes TikTok ads that are turned off.',
    async test(env, v) {
      const ids = encodeURIComponent(JSON.stringify([v.tiktok_advertiser]));
      const r = await ask(`https://business-api.tiktok.com/open_api/v1.3/advertiser/info/?advertiser_ids=${ids}`, { headers: { 'Access-Token': v.tiktok_token } });
      return r.status === 200 && r.data?.code === 0 && r.data?.data?.list?.length ? yes('TikTok works.') : refused('TikTok', r.status);
    },
  },
  {
    id: 'postiz', name: 'Postiz', title: 'Postiz: plan your posts', optional: true,
    why: 'Plan posts for TikTok and Instagram in one place.',
    cost: 'From 29 dollars a month, with 7 free days.',
    links: [['https://postiz.com', 'Make a Postiz account'], ['https://platform.postiz.com/settings', 'Postiz settings']],
    how: ['Make an account.', 'Connect your TikTok and Instagram inside Postiz.', 'Open "Settings", then "Developers", then "Public API".', 'Copy the key and paste it below.'],
    see: 'A box named "Public API" with a long key and a copy button.',
    fields: [{ name: 'postiz_key', label: 'Postiz key', kind: 'secret', pattern: /^[^\s<>"]{16,300}$/, wrong: 'That does not look like a Postiz key. Copy the whole key.' }],
    async test(env, v) {
      const r = await ask('https://api.postiz.com/public/v1/integrations', { headers: { authorization: v.postiz_key } });
      return r.status === 200 && Array.isArray(r.data) ? yes('Postiz works.') : refused('Postiz', r.status);
    },
  },
  {
    id: 'shopify', name: 'Shopify', title: 'Shopify: a second shop', optional: true,
    why: 'Only if you also want a Shopify shop. Put a box there with one press. Paid orders come back here.',
    cost: 'About 29 dollars a month, paid for a year, or 39 dollars month to month.',
    links: [['https://www.shopify.com', 'Make a Shopify store'], ['https://dev.shopify.com/dashboard', 'Shopify app page']],
    how: [
      'Make your Shopify store.',
      'On the app page, press "Create app".',
      'Under "Versions", add the four things on the next line. Then press "Release".',
      'write_products, write_publications, read_orders, write_merchant_managed_fulfillment_orders',
      'Open the app "Settings", then "Access requests". Find "Protected customer data" and press "Manage". Pick name, address, email and phone. Press "Request access".',
      'Press "Install app", pick your store, then "Install".',
      'Open the app "Settings". Copy "Client ID" and "Client secret". Paste them below.',
    ],
    see: 'A settings page with "Client ID" and a hidden "Client secret".',
    fields: [
      { name: 'shopify_shop', label: 'Shop address (ends in .myshopify.com)', kind: 'text', placeholder: 'yourname.myshopify.com', pattern: /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/, wrong: 'Write your shop address like yourname.myshopify.com.' },
      { name: 'shopify_client_id', label: 'Client ID', kind: 'text', pattern: /^[A-Za-z0-9]{16,64}$/, wrong: 'That does not look like a Client ID. Copy the whole thing.' },
      { name: 'shopify_secret', label: 'Client secret', kind: 'secret', pattern: /^[A-Za-z0-9_]{16,100}$/, wrong: 'That does not look like a Client secret. Copy the whole thing.' },
    ],
    async test(env, v) {
      const d = await door({ shop: v.shopify_shop, id: v.shopify_client_id, secret: v.shopify_secret });
      if (!d.token) return refused('Shopify', d.status);
      const r = await gql(v.shopify_shop, d.token, '{ currentAppInstallation { accessScopes { handle } } }');
      const have = r.ok ? r.data.currentAppInstallation?.accessScopes?.map((x) => x.handle) : null;
      if (!have) return refused('Shopify', r.status);
      const missing = SHOPIFY_NEEDS.filter((n) => !have.includes(n));
      return missing.length ? no(`Shopify works, but your app is missing: ${missing.join(', ')}. Add them under "Versions" and press "Release".`) : yes('Shopify works.');
    },
    async after(env, v, { origin }) {
      return yes((await listen(env, origin)) ? 'New paid orders will show up on Orders.' : 'We look for new orders every 15 minutes.');
    },
  },
  {
    id: 'whop', name: 'Whop', title: 'Whop: a second place to sell', optional: true,
    why: 'Only if you also want to sell on Whop. Put a box there with one press, or start a paid Drop Club. Paid orders come back here.',
    cost: 'Free to join. Whop keeps about 2.7% of a sale plus 30 cents.',
    links: [['https://whop.com', 'Make a Whop account'], ['https://whop.com/dashboard/developer', 'Whop keys page']],
    how: ['Make your Whop account.', 'Open the keys page. Find "Account API Keys". Press "Create".', 'Pick "Admin". Copy the key and paste it below.'],
    see: 'A part called "Account API Keys" with a "Create" button.',
    fields: [{ name: 'whop_key', label: 'Whop key', kind: 'secret', pattern: /^[^\s<>"]{16,300}$/, wrong: 'That does not look like a Whop key. Copy the whole key.' }],
    async test(env, v) {
      const r = await ask('https://api.whop.com/api/v1/accounts/me', { headers: { authorization: `Bearer ${v.whop_key}`, 'api-version-date': WHOP_VERSION } });
      return r.status === 200 && r.data?.id ? yes('Whop works.') : refused('Whop', r.status);
    },
    async after(env, v, { origin }) {
      return yes((await listenWhop(env, origin)) ? 'New paid orders will show up on Orders.' : 'We look for new orders every 15 minutes.');
    },
  },
];

export const step = (id) => STEPS.find((s) => s.id === id);

// Every account with what is saved and whether it is connected right now.
export async function accounts(env) {
  const list = [];
  for (const s of STEPS) {
    const hints = await Promise.all(s.fields.map((f) => secretHint(env, f.name)));
    let done = (await getSetting(env, `ok_${s.id}`)) === '1' && hints.every(Boolean);
    if (s.id === 'stripe') done = done && (await hookOn(env));
    list.push({ ...s, done, saved: hints.some(Boolean), hints });
  }
  return list;
}

const mark = (env, id, on) => setSetting(env, `ok_${id}`, on ? '1' : '');

// The values for a step: what she typed, or what is already saved for a box she left empty.
async function valuesFor(env, s, typed) {
  const values = {};
  for (const f of s.fields) values[f.name] = typed?.[f.name] || (await readSecret(env, f.name));
  return values;
}

// Press "Test again": check the saved key, and believe only a good answer.
export async function testStep(env, s, ctx) {
  let result;
  try {
    const values = await valuesFor(env, s);
    if (s.fields.some((f) => !values[f.name])) return no(`Save your ${s.name} details first.`);
    result = await s.test(env, values, ctx);
    if (result.ok && s.id === 'stripe' && !(await hookOn(env))) {
      await makeWebhook(env, values.stripe_secret, ctx.origin);
    }
  } catch {
    result = no('That did not work. Paste the key again and save.');
  }
  await mark(env, s.id, result.ok);
  return result;
}

// Press "Save and test".
export async function saveStep(env, s, typed, ctx) {
  let values;
  try {
    values = await valuesFor(env, s, typed);
  } catch {
    // A saved key we can no longer read: she has to paste every box again.
    values = { ...typed };
  }
  for (const f of s.fields) {
    if (/^pk_/.test(values[f.name] || '')) return no('That is the public key. Copy the one called "Secret key". It starts with sk_.');
    if (!f.pattern.test(values[f.name] || '')) return no(f.wrong);
  }
  let result = s.checkFirst ? await s.test(env, values, ctx) : null;
  if (result && !result.ok) return result;
  // A different Stripe key: take the old order link away while the old key is still here.
  let linkLeft = false;
  if (s.id === 'stripe') {
    let old = '';
    try { old = await readSecret(env, 'stripe_secret'); } catch { old = ''; }
    if (old !== values.stripe_secret && (old || (await getSetting(env, 'stripe_webhook_id')))) linkLeft = !(await dropWebhook(env, values.stripe_secret));
  }
  for (const f of s.fields) await saveSecret(env, f.name, values[f.name]);
  await mark(env, s.id, false);
  if (s.id === 'resend') await mark(env, 'domain', false);
  if (!result) result = await s.test(env, values, ctx);
  await mark(env, s.id, result.ok);
  if (result.ok && s.after) {
    const extra = await s.after(env, values, ctx);
    return { ok: extra.ok, say: [result.say, extra.say, linkLeft ? LINK_LEFT : ''].filter(Boolean).join(' ') };
  }
  return result;
}

export async function forgetStep(env, s) {
  // Whop is told to stop sending alerts while we still hold the key that can say so.
  if (s.id === 'whop') await unlistenWhop(env);
  const linkLeft = s.id === 'stripe' ? !(await dropWebhook(env)) : false;
  for (const f of s.fields) await forgetSecret(env, f.name);
  await mark(env, s.id, false);
  if (s.id === 'stripe') await forgetSecret(env, 'stripe_webhook');
  if (s.id === 'resend') await mark(env, 'domain', false);
  if (s.id === 'shopify') await resetSync(env);
  if (s.id === 'whop') await resetWhopSync(env);
  return { linkLeft };
}

export const stripeMode = async (env) => {
  try { return keyMode((await readSecret(env, 'stripe_secret')) || env.STRIPE_SECRET_KEY || ''); } catch { return null; }
};
