import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CATALOGUE } from '../src/catalogue.js';
import { MANIFEST, createGitHubApp, secretNames, withVars } from '../setup.mjs';
import { reply } from './helpers.js';

test('the app asks GitHub for exactly what the catalogue can hand out', () => {
  const need = { metadata: 'read', members: 'read' };
  for (const c of Object.values(CATALOGUE.github.capabilities)) if (need[c.permission] !== 'write') need[c.permission] = c.level;
  assert.deepEqual(MANIFEST.default_permissions, need);
  assert.ok(MANIFEST.name.length <= 34);
});

test('only this setup\'s own answer from GitHub is taken, and it is stored', async () => {
  let saved;
  const asked = [];
  const port = 18765;
  let base;
  const up = new Promise((r) => { base = r; });
  const done = createGitHubApp({ port, ready: base, save: (x) => { saved = x; },
    fetch: async (u) => { asked.push(u); return reply({ id: 9, slug: 'nexus', client_id: 'Iv1.x', client_secret: 's', pem: 'P' }); } });
  const url = await up;
  const page = await (await fetch(url)).text();
  const state = /state=([\w-]+)/.exec(page)[1];
  assert.equal((await fetch(`${url}created?code=c&state=wrong`)).status, 400);
  assert.equal((await fetch(`${url}created?code=../x&state=${state}`)).status, 400);
  assert.equal(asked.length, 0);
  assert.equal((await fetch(`${url}created?code=abc&state=${state}`)).status, 200);
  assert.equal(await done, 'nexus');
  assert.deepEqual(asked, ['https://api.github.com/app-manifests/abc/conversions']);
  assert.deepEqual(saved, { vars: { GITHUB_APP_ID: 9, GITHUB_APP_SLUG: 'nexus', GITHUB_CLIENT_ID: 'Iv1.x' }, secrets: { GITHUB_CLIENT_SECRET: 's', GITHUB_APP_PRIVATE_KEY: 'P' } });
});

test('writing values changes only their own lines', () => {
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const out = withVars(toml, { VERCEL_CLIENT_ID: 'abc' });
  assert.deepEqual(out.split('\n').filter((l, i) => l !== toml.split('\n')[i]), ['VERCEL_CLIENT_ID = "abc"']);
  assert.throws(() => withVars(toml, { VERCEL_CLIENT_ID: '"\nUSERS = "x' }));
  assert.throws(() => withVars(toml, { NOPE: 'x' }));
});

test('a Worker that does not exist has no secrets, and no other failure is taken for that', () => {
  const failing = (message) => () => { throw new Error(message); };
  assert.deepEqual(secretNames(() => 'banner\n[{"name":"NEXUS_KEYS","type":"secret_text"}]'), ['NEXUS_KEYS']);
  assert.deepEqual(secretNames(failing('failed\n[ERROR] Worker "nexus" not found.')), []);
  assert.throws(() => secretNames(failing('failed\nfetch failed')));
  assert.throws(() => secretNames(failing('failed\nNot logged in.')));
});
