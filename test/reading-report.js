// Runs after the tests (the test reporter hides warnings, so this prints on its own).
// Reads every page the owner sees. Hard words only warn; a page that does not open fails.
import assert from 'node:assert/strict';
import { makeShop } from './harness.js';
import { LIMIT, warnIfHard } from './reading.js';

const OWNER = ['/admin', '/admin/start', '/admin/research', '/admin/products', '/admin/orders', '/admin/messages',
  '/admin/friends', '/admin/reviews', '/admin/suppliers', '/admin/connections', '/admin/money', '/admin/settings', '/admin/more', '/admin/tiktok', '/admin/drop',
  '/admin/ads', '/admin/ads/1', '/admin/guide'];

const shop = makeShop();
await shop.signIn();
// The ads page for one box only opens when the shop has a real box.
shop.env.DB.raw.exec(`INSERT INTO products (id, slug, name, price_cents, cost_cents, status, is_sample, in_stock, created_at)
  VALUES (1, 'night-box', 'Night Box', 4200, 1500, 'live', 0, 1, 1)`);
let hard = 0;
for (const path of OWNER) {
  const res = await shop.req(path);
  assert.equal(res.status, 200, path);
  const score = warnIfHard(path, res.text);
  assert.ok(score.words >= 10, `${path} has almost no words to read`);
  if (score.grade > LIMIT) hard += 1;
}
console.log(`READING: ${OWNER.length} owner pages read, ${hard} above grade ${LIMIT}.`);
