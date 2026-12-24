import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIMIT, textOf, warnIfHard } from './reading.js';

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
