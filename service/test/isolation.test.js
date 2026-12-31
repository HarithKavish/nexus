// The promise that matters most: nothing of one person's is ever reachable by another.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { open, seal } from '../src/crypto.js';
import { ALICE, BOB, MALLORY, cookies, found, reply, world } from './helpers.js';

const rejects = (p, status) => assert.rejects(p, (e) => e.status === status || assert.fail(`wanted ${status}, got ${e.status} ${e.message}`));

async function two() {
  const w = world((url) => (url.includes('api.cloudflare.com') ? reply({ result: ['zone'] }) : reply({}, 404)));
  for (const p of [ALICE, BOB]) await w.vault(p, 'signIn', { name: p === ALICE ? 'Alice' : 'Bob' });
  const c = await w.vault(ALICE, 'connect', { provider: 'cloudflare', found: found({ name: 'alice-account' }) });
  const a = await w.vault(ALICE, 'addAgent', { name: 'helper' });
  await w.vault(ALICE, 'grant', { agent: a.id, connection: c.id, capability: 'dns:read', resources: ['*'] });
  return { ...w, c, a };
}

test('a person sees only their own things', async () => {
  const w = await two();
  const bob = await w.vault(BOB, 'overview');
  assert.deepEqual([bob.connections, bob.agents, bob.grants], [[], [], []]);
  assert.ok(!JSON.stringify(bob).includes('alice'));
});

test("knowing another person's IDs is no use", async () => {
  const w = await two();
  const b = await w.vault(BOB, 'addAgent', { name: 'spy' });
  await rejects(w.vault(BOB, 'grant', { agent: b.id, connection: w.c.id, capability: 'dns:read', resources: ['*'] }), 404);
  await rejects(w.vault(BOB, 'disconnect', { id: w.c.id }), 404);
  await rejects(w.vault(BOB, 'refreshConnection', { id: w.c.id }), 404);
  await rejects(w.vault(BOB, 'removeAgent', { id: w.a.id }), 404);
  assert.equal((await w.vault(ALICE, 'overview')).connections.length, 1);
});

test("an agent's key opens only its owner's vault", async () => {
  const w = await two();
  const key = { id: w.a.id, secret: w.a.secret };
  const call = { key, provider: 'cloudflare', method: 'GET', path: '/zones' };
  assert.equal((await w.vault(ALICE, 'authorizeCall', call)).token, 'PLATFORM-SECRET');
  await rejects(w.vault(BOB, 'authorizeCall', call), 401);
});

test('a vault refuses anyone but the person it was made for', async () => {
  const w = await two();
  // As if routing had gone wrong and sent Bob to Alice's database.
  await rejects(w.get(ALICE).vault.checkSession(BOB, { token: 'x' }), 401);
  assert.throws(() => w.get(ALICE).vault.overview(BOB), { status: 401 });
  await rejects(w.get(ALICE).vault.signIn(BOB, { name: 'Bob' }), 401);
});

test("a sealed secret opens only for its own person and connection", async () => {
  const { env } = world();
  const s = await seal(env, ALICE, 'c1', { access: 'top' });
  assert.ok(!s.includes('top'));
  assert.deepEqual(await open(env, ALICE, 'c1', s), { access: 'top' });
  await assert.rejects(open(env, BOB, 'c1', s));
  await assert.rejects(open(env, ALICE, 'c2', s));
});

test('secrets, keys and sessions are not stored readably', async () => {
  const w = await two();
  const { db } = w.get(ALICE);
  const all = JSON.stringify(['meta', 'sessions', 'connections', 'agents', 'grants', 'audit'].map((t) => db.prepare(`SELECT * FROM ${t}`).all()));
  assert.ok(!all.includes('PLATFORM-SECRET'));
  assert.ok(!all.includes(w.a.secret));
});

test('the overview never carries a secret', async () => {
  const w = await two();
  const o = JSON.stringify(await w.vault(ALICE, 'overview'));
  assert.ok(!o.includes('PLATFORM-SECRET') && !o.includes('"secret"') && !o.includes('"hash"'));
});

test('guessing at people leaves no vault behind', async () => {
  const w = world();
  await rejects(w.vault(MALLORY, 'checkSession', { token: 'x' }), 401);
  assert.equal(w.get(MALLORY).db.prepare('SELECT COUNT(*) n FROM sqlite_master').get().n, 0);
});

// --- through the front door -------------------------------------------------------------------

const account = (sub) => (url) => {
  if (url.endsWith('/api/oauth/token')) return reply({ access_token: 't' });
  if (url.endsWith('/api/oauth/userinfo')) return reply({ sub, name: 'Someone' });
  if (url === 'https://github.com/login/oauth/access_token') return reply({ access_token: 'ghu', refresh_token: 'ghr', expires_in: 28800 });
  if (url === 'https://api.github.com/user') return reply({ id: 7, login: 'someone' });
  if (url.includes('/user/installations')) return reply({ installations: [] });
  return reply({}, 404);
};

async function signIn(w) {
  const start = await w.send('/signin', { form: {} });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  return w.send(`/signin/callback?code=c&state=${state}`, { cookie: cookies(start) });
}

test('signing in through the Account opens your own Nexus', async () => {
  const w = world(account(ALICE));
  const done = await signIn(w);
  assert.equal(done.status, 303);
  const set = done.headers.getSetCookie().join('\n');
  assert.match(set, /__Host-nexus=[^;]+; Path=\/; Secure; HttpOnly; SameSite=Lax/);
  const home = await w.send('/', { cookie: cookies(done) });
  assert.match(await home.text(), /Connected platforms/);
  assert.match(home.headers.get('content-security-policy'), /default-src 'none'/);
});

test('the sign-in button may pass through every address the Account uses', async () => {
  // Chrome drops the press without a word when one of them is missing from form-action.
  const page = await world(account(ALICE)).send('/');
  const allowed = /form-action ([^;]+)/.exec(page.headers.get('content-security-policy'))[1].split(' ');
  for (const host of ['https://account.harithkavish.com', 'https://auth.harithkavish.com']) assert.ok(allowed.includes(host), host);
});

test('someone not on the list gets their ID and nothing else', async () => {
  const w = world(account(MALLORY));
  const done = await signIn(w);
  assert.equal(done.status, 403);
  assert.match(await done.text(), new RegExp(MALLORY));
  assert.equal(cookies(done), '');
  assert.equal(w.vaults.size, 0);
});

test('taking someone off the list ends their session and their agents at once', async () => {
  const w = world(account(ALICE));
  const cookie = cookies(await signIn(w));
  const page = await (await w.send('/agents/add', { cookie, form: { name: 'helper' } })).text();
  const headers = { authorization: `Bearer ${/nx_[\w.-]+/.exec(page)[0]}` };
  assert.equal((await w.send('/v1/me', { headers })).status, 200);
  w.env.USERS = BOB;
  assert.equal((await w.send('/v1/me', { headers })).status, 401);
  assert.doesNotMatch(await (await w.send('/', { cookie })).text(), /Connected platforms/);
});

test('an empty list lets nobody in', async () => {
  const w = world(account(ALICE));
  w.env.USERS = '';
  assert.equal((await signIn(w)).status, 403);
});

test('a forged or altered cookie is not a session', async () => {
  const w = world(account(ALICE));
  const cookie = cookies(await signIn(w));
  const [v, body, mac] = cookie.replace('__Host-nexus=', '').split('.');
  const swapped = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url')), sub: BOB })).toString('base64url');
  for (const bad of [`${v}.${swapped}.${mac}`, `9.${body}.${mac}`, 'nonsense', `${v}.${body}`]) {
    assert.doesNotMatch(await (await w.send('/', { cookie: `__Host-nexus=${bad}` })).text(), /Connected platforms/);
  }
});

test('forms from another site, or a sibling subdomain, are refused', async () => {
  const w = world(account(ALICE));
  const cookie = cookies(await signIn(w));
  for (const origin of ['https://evil.example', 'https://harithkavish.com', null]) {
    assert.equal((await w.send('/pause', { cookie, form: { paused: 'yes' }, origin })).status, 403);
  }
});

test('a form with a file or nothing where an ID belongs is a plain refusal', async () => {
  const w = world(account(ALICE));
  const cookie = cookies(await signIn(w));
  const upload = new FormData();
  upload.set('id', new File(['x'], 'x.txt'));
  for (const path of ['/connections/refresh', '/connections/remove', '/agents/set', '/grants/add']) {
    const statuses = [(await w.send(path, { method: 'POST', cookie, body: upload })).status, (await w.send(path, { cookie, form: {} })).status];
    assert.ok(statuses.every((s) => s === 400 || s === 404), `${path} answered ${statuses}`);
  }
});

test('one person cannot be handed a connection another started', async () => {
  const w = world(account(ALICE));
  const alice = cookies(await signIn(w));
  const start = await w.send('/connect/github', { cookie: alice, form: {} });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const w2 = { ...w };
  const { token } = await w2.vault(BOB, 'signIn', { name: 'Bob' });
  const { sign } = await import('../src/crypto.js');
  const bob = `__Host-nexus=${await sign(w.env, 'session', { sub: BOB, token })}`;
  const res = await w.send(`/connect/github/callback?code=c&state=${state}`, { cookie: `${bob}; ${cookies(start)}` });
  assert.equal(res.status, 403);
  assert.equal((await w.vault(BOB, 'overview')).connections.length, 0);
  // The same link works for the person who started it.
  assert.equal((await w.send(`/connect/github/callback?code=c&state=${state}`, { cookie: `${alice}; ${cookies(start)}` })).status, 303);
  assert.equal((await w.vault(ALICE, 'overview')).connections.length, 1);
});

test('a sign-in link is not a connection link, and both expire', async () => {
  const w = world(account(ALICE));
  const start = await w.send('/signin', { form: {} });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  assert.equal((await w.send(`/signin/callback?code=c&state=wrong`, { cookie: cookies(start) })).status, 400);
  w.clock.t += 11 * 60_000;
  assert.equal((await w.send(`/signin/callback?code=c&state=${state}`, { cookie: cookies(start) })).status, 400);
});

test('names from outside cannot put code on the page', async () => {
  const w = world(account(ALICE));
  const cookie = cookies(await signIn(w));
  await w.vault(ALICE, 'connect', { provider: 'neon', found: found({ name: '<script>alert(1)</script>" onx="', detail: { projects: [{ id: '<b>', name: '<i>' }] } }) });
  const text = await (await w.send('/', { cookie })).text();
  assert.ok(!/<script|<b>|<i>|" onx/.test(text));
});

test('erasing removes everything', async () => {
  const w = world(account(ALICE));
  const cookie = cookies(await signIn(w));
  await w.vault(ALICE, 'connect', { provider: 'neon', found: found() });
  assert.equal((await w.send('/erase', { cookie, form: { confirm: 'no' } })).status, 400);
  assert.equal((await w.send('/erase', { cookie, form: { confirm: 'delete' } })).status, 303);
  assert.equal(w.get(ALICE).db.prepare('SELECT COUNT(*) n FROM connections').get().n, 0);
  assert.doesNotMatch(await (await w.send('/', { cookie })).text(), /Connected platforms/);
});

test('each person has an encryption key of their own', async (t) => {
  const { env } = world();
  const infos = [];
  const real = crypto.subtle.deriveKey.bind(crypto.subtle);
  t.mock.method(crypto.subtle, 'deriveKey', (how, ...rest) => { infos.push(Buffer.from(how.info).toString()); return real(how, ...rest); });
  await seal(env, ALICE, 'c', {});
  await seal(env, BOB, 'c', {});
  assert.equal(new Set(infos).size, 2);
});
