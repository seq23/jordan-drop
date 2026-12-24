// Runs after the tests (the test reporter hides warnings, so this prints on its own).
// Reads every page the owner sees. Hard words only warn; a page that does not open fails.
import assert from 'node:assert/strict';
import { makeShop } from './harness.js';
import { LIMIT, warnIfHard } from './reading.js';

const OWNER = ['/admin', '/admin/start', '/admin/research', '/admin/products', '/admin/orders', '/admin/messages',
  '/admin/friends', '/admin/reviews', '/admin/suppliers', '/admin/connections', '/admin/money', '/admin/settings', '/admin/more', '/admin/tiktok', '/admin/drop'];

const shop = makeShop();
await shop.signIn();
let hard = 0;
for (const path of OWNER) {
  const res = await shop.req(path);
  assert.equal(res.status, 200, path);
  const score = warnIfHard(path, res.text);
  assert.ok(score.words >= 10, `${path} has almost no words to read`);
  if (score.grade > LIMIT) hard += 1;
}
console.log(`READING: ${OWNER.length} owner pages read, ${hard} above grade ${LIMIT}.`);
