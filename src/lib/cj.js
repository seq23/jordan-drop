// CJ Dropshipping, TEST ORDERS ONLY (panel decision 1). Every order goes to createOrderV3 with
// isSandbox 1: CJ makes no charge, ships nothing, and createOrderV3 never pays. There is no path
// here that can send a real order. A test never moves the shop order on: nothing was shipped.
// API: developers.cjdropshipping.com/en/api/api2/api/{auth,product,logistic,shopping}.html
import { ask, run, one, clip } from './core.js';
import { readSecret } from './security.js';

const BASE = 'https://developers.cjdropshipping.com/api2.0/v1';
// CJ allows about one call a second.
const gap = (env) => new Promise((done) => setTimeout(done, Number(env.CJ_GAP_MS ?? 1100)));

const no = (say) => ({ ok: false, say });

async function call(env, path, { token, body } = {}) {
  const init = body
    ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    : { headers: {} };
  if (token) init.headers['CJ-Access-Token'] = token;
  let r;
  for (let tries = 0; tries < 2; tries += 1) {
    await gap(env);
    r = await ask(`${BASE}${path}`, init);
    if (r.status !== 429) break;
  }
  const ok = r.status === 200 && r.data?.result === true && !!r.data?.data;
  return { ok, data: ok ? r.data.data : null, answered: r.status === 200, why: clip(String(r.data?.message || ''), 150) };
}

// The address is kept as text: street line(s), then "City, ST 12345".
export function usAddress(text) {
  const rows = String(text || '').split('\n').map((x) => x.trim()).filter(Boolean);
  const last = /^(.+), ([A-Z]{2}) (\d{5}(?:-\d{4})?)$/.exec(rows.pop() || '');
  if (!last || !rows.length) return null;
  return { street: rows[0], street2: rows.slice(1).join(', '), city: last[1], state: last[2], zip: last[3] };
}

// The products on this order, with the CJ item code she saved on each (the cj_vid column).
export async function cjItems(env, order) {
  const out = [];
  for (const line of JSON.parse(order.items)) {
    const p = await one(env, 'SELECT cj_vid FROM products WHERE id = ?1', Number(line.id) || 0);
    out.push({ name: line.name, qty: Number(line.qty) || 1, code: String(p?.cj_vid || '').trim() });
  }
  return out;
}

export async function sendCjTest(env, order) {
  if (!order.test) return no('This is a real order. The CJ button only sends practice orders.');
  if (order.status !== 'new') return no('Only a new order can be tried with CJ.');
  if (order.cj_test_ref) return no('CJ already has a TEST order for this one.');
  const key = await readSecret(env, 'cj_key');
  if (!key) return no('Connect CJ first, on Connections.');
  const to = usAddress(order.address);
  if (!to) return no('We cannot read this address as a US address. Nothing was sent to CJ.');
  const items = await cjItems(env, order);
  if (!items.length || items.some((i) => !i.code)) return no('Each box needs a CJ item code first. Add it on the product page.');

  const signIn = await call(env, '/authentication/getAccessToken', { body: { apiKey: key } });
  const token = signIn.data?.accessToken;
  if (!token) return no(signIn.answered ? 'CJ did not take your key. Test it again on Connections.' : 'CJ did not answer. Nothing was sent. Try again in a minute.');

  const products = [];
  for (const item of items) {
    const found = await call(env, `/product/query?variantSku=${encodeURIComponent(item.code)}`, { token });
    const variant = (found.data?.variants || []).find((v) => v.variantSku === item.code);
    if (!variant?.vid) return no(found.answered ? `CJ does not know the item code for ${item.name}. Copy it again from CJ. Nothing was sent.` : 'CJ did not answer. Nothing was sent. Try again in a minute.');
    products.push({ vid: variant.vid, quantity: item.qty });
  }

  // Ask where CJ can ship it from: its US stock first, then China.
  let from = '', ways = [];
  for (const start of ['US', 'CN']) {
    const freight = await call(env, '/logistic/freightCalculate', { token, body: { startCountryCode: start, endCountryCode: 'US', products } });
    ways = Array.isArray(freight.data) ? freight.data.filter((w) => w.logisticName) : [];
    if (ways.length) { from = start; break; }
    if (!freight.answered) return no('CJ did not answer. Nothing was sent. Try again in a minute.');
  }
  if (!from) return no('CJ showed no way to ship these to this address. Nothing was sent.');
  const way = ways.sort((a, b) => (Number(a.logisticPrice) || 0) - (Number(b.logisticPrice) || 0))[0];

  const made = await call(env, '/shopping/order/createOrderV3', {
    token,
    body: {
      orderNumber: `JD-TEST-${order.id}-${order.paid_at}`,
      isSandbox: 1,
      remark: 'TEST order. Do not ship.',
      shippingCountryCode: 'US', shippingCountry: 'United States',
      shippingProvince: to.state, shippingCity: to.city, shippingZip: to.zip,
      shippingAddress: to.street, shippingAddress2: to.street2,
      shippingCustomerName: order.name || 'TEST Buyer', shippingPhone: order.phone || '',
      logisticName: way.logisticName, fromCountryCode: from, products,
    },
  });
  const ref = String(made.data?.orderId || '');
  if (!ref) {
    if (!made.answered) return no('CJ did not answer, so we do not know if the test order got there. Look in CJ before you try again.');
    return no(`CJ did not take the test order.${made.why ? ` CJ said: ${made.why}` : ''}`);
  }
  await run(env, 'UPDATE orders SET cj_test_ref = ?2 WHERE id = ?1', order.id, ref);
  return { ok: true, ref, say: 'CJ got a TEST order. Nothing will ship and nothing is charged.' };
}
