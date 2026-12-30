// A preview must never write to the live database or the live picture bucket.
// Cloudflare: a version link (preview_urls) runs a version against the live resources, a Preview only
// gets what the `previews` block names, and `wrangler dev --remote` uses the preview_* ids.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const config = JSON.parse(read('wrangler.jsonc'));
const previews = config.previews || {};

test('version links, which run against the live database, are switched off', () => {
  assert.equal(config.preview_urls, false);
});

test('a Preview has its own database for every live database', () => {
  assert.ok(config.d1_databases.length > 0);
  for (const live of config.d1_databases) {
    const own = (previews.d1_databases || []).find((d) => d.binding === live.binding);
    assert.ok(own, `no preview database for ${live.binding}`);
    assert.ok(own.database_id && own.database_id !== live.database_id, `${live.binding} preview uses the live database`);
    assert.notEqual(own.database_name, live.database_name);
  }
});

test('a Preview has its own bucket for every live bucket', () => {
  assert.ok(config.r2_buckets.length > 0);
  for (const live of config.r2_buckets) {
    const own = (previews.r2_buckets || []).find((b) => b.binding === live.binding);
    assert.ok(own, `no preview bucket for ${live.binding}`);
    assert.ok(own.bucket_name && own.bucket_name !== live.bucket_name, `${live.binding} preview uses the live bucket`);
  }
});

test('wrangler dev --remote and the preview migrations use the preview copies', () => {
  for (const live of config.d1_databases) {
    const own = previews.d1_databases.find((d) => d.binding === live.binding);
    assert.equal(live.preview_database_id, own.database_id);
  }
  for (const live of config.r2_buckets) {
    const own = previews.r2_buckets.find((b) => b.binding === live.binding);
    assert.equal(live.preview_bucket_name, own.bucket_name);
  }
  assert.match(JSON.parse(read('package.json')).scripts.preview, /d1 migrations apply jordan-drop --remote --preview && wrangler preview$/);
});

test('no live schedule runs in a Preview, and the AI binding is there', () => {
  assert.equal(previews.triggers, undefined);
  assert.equal(previews.ai?.binding, config.ai.binding);
});
