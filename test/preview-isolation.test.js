// A preview must never write to the live database or the live picture bucket, and it must have an address.
// Cloudflare: a version link (preview_urls) runs a version against the live resources. So the preview is a
// second Worker (env.preview), which gets only the bindings its own block names, on its own workers.dev
// address. `wrangler dev --remote` uses the preview_* ids.
// Docs: developers.cloudflare.com/workers/wrangler/environments/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const config = JSON.parse(read('wrangler.jsonc'));
const preview = config.env?.preview || {};
const scripts = JSON.parse(read('package.json')).scripts;

test('version links, which run against the live database, are switched off', () => {
  assert.equal(config.preview_urls, false);
  assert.ok(preview.preview_urls !== true, 'the preview Worker turns version links back on');
});

test('the preview Worker has an address to open', () => {
  assert.equal(preview.workers_dev, true);
  assert.equal(preview.name, undefined, 'a name here could be the live Worker');
  assert.equal(preview.routes, undefined);
});

test('the preview Worker has its own database for every live database', () => {
  assert.ok(config.d1_databases.length > 0);
  for (const live of config.d1_databases) {
    const own = (preview.d1_databases || []).find((d) => d.binding === live.binding);
    assert.ok(own, `no preview database for ${live.binding}`);
    assert.ok(own.database_id && own.database_id !== live.database_id, `${live.binding} preview uses the live database`);
    assert.notEqual(own.database_name, live.database_name);
    assert.equal(own.migrations_dir, live.migrations_dir);
  }
});

test('the preview Worker has its own bucket for every live bucket', () => {
  assert.ok(config.r2_buckets.length > 0);
  for (const live of config.r2_buckets) {
    const own = (preview.r2_buckets || []).find((b) => b.binding === live.binding);
    assert.ok(own, `no preview bucket for ${live.binding}`);
    assert.ok(own.bucket_name && own.bucket_name !== live.bucket_name, `${live.binding} preview uses the live bucket`);
  }
});

test('wrangler dev --remote uses the preview copies', () => {
  for (const live of config.d1_databases) {
    const own = preview.d1_databases.find((d) => d.binding === live.binding);
    assert.equal(live.preview_database_id, own.database_id);
  }
  for (const live of config.r2_buckets) {
    const own = preview.r2_buckets.find((b) => b.binding === live.binding);
    assert.equal(live.preview_bucket_name, own.bucket_name);
  }
});

test('npm run preview migrates the preview database and puts the change on the preview Worker only', () => {
  const [migrate, ship, ...rest] = scripts.preview.split(' && ');
  const own = preview.d1_databases[0].database_name;
  assert.equal(migrate, `wrangler d1 migrations apply ${own} --env preview --remote`);
  assert.equal(ship, 'wrangler deploy --env preview');
  assert.deepEqual(rest, []);
  assert.ok(scripts.deploy.endsWith('wrangler deploy --env=""'), 'the live deploy names the live Worker');
});

test('no live schedule runs on the preview Worker, and the AI binding is there', () => {
  assert.deepEqual(preview.triggers, { crons: [] });
  assert.equal(preview.ai?.binding, config.ai.binding);
});
