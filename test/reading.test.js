import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeShop } from './harness.js';
import { LIMIT, textOf, warnIfHard } from './reading.js';

const OWNER = ['/admin', '/admin/start', '/admin/research', '/admin/products', '/admin/orders', '/admin/messages',
  '/admin/friends', '/admin/reviews', '/admin/suppliers', '/admin/connections', '/admin/money', '/admin/settings', '/admin/more'];

test('the reading check warns on hard words and stays quiet on easy ones', () => {
  const said = [];
  const hard = '<p>Organizational considerations necessitate comprehensive authentication configuration beforehand.</p>';
  const easy = '<p>Press the pink button. Then you are done.</p>';
  assert.ok(warnIfHard('hard', hard, (line) => said.push(line)).grade > LIMIT);
  assert.ok(warnIfHard('easy', easy, (line) => said.push(line)).grade <= LIMIT);
  assert.equal(said.length, 1);
  assert.match(said[0], /^READING hard: grade .*authentication/);
});

test('words inside scripts and styles are not read', () => {
  assert.doesNotMatch(textOf('<style>.pill{color:red}</style><script>const secretive = 1;</script><p>Hi there</p>'), /pill|secretive/);
});

test('every page the owner sees is read and scored', async () => {
  const shop = makeShop();
  await shop.signIn();
  for (const path of OWNER) {
    const res = await shop.req(path);
    if (res.status >= 300) continue;
    assert.equal(res.status, 200, path);
    assert.ok(warnIfHard(path, await res.text()).words >= 10, `${path} has almost no words to read`);
  }
  assert.equal((await shop.req('/admin/start')).status, 200);
});
