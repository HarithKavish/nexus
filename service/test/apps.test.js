// Our phone apps: approved by the person, for one thing, and only the app that asked gets the key.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256, sign } from '../src/crypto.js';
import { ALICE, BOB, MALLORY, cookies, found, reply, world } from './helpers.js';

const VERIFIER = 'v'.repeat(43);
const STATE = 's'.repeat(22);
const GH = (owner = 'HarithKavish') => ({ user: { id: 7, login: owner }, checked: Date.UTC(2027, 0, 2), installations: [{ id: 5, owner, repositories: 'all' }] });
const PICTURE = 'https://lh3.example.com/a/alice=s96';
const ARCHIVE = 'https://api.github.com/repos/HarithKavish/game-archive/';
const FILE = 'https://release-assets.githubusercontent.com/x/pop.apk?sig=short';
const release = (tag, id, over = {}) => ({ tag_name: tag, body: 'Notes', draft: false, prerelease: false, assets: [{ id, name: 'a.apk', state: 'uploaded', size: 7 }], ...over });
const CATALOG = { games: [{ slug: 'pop', name: 'Pop', package_name: 'com.example.pop', shared: true }, { slug: 'mine', name: 'Mine', package_name: 'com.example.mine' }, { slug: 'nearly', name: 'Nearly', package_name: 'com.example.nearly', shared: 'yes' }, { slug: '../x', name: 'Bad', shared: true }] };
const platform = (url, init) => {
  if (url.endsWith('/access_tokens')) return reply({ token: 'ghs_short', expires_at: '2027-01-02T01:00:00Z', permissions: { contents: 'read' } });
  if (url.endsWith('/api/oauth/token')) return reply({ access_token: 't' });
  if (url.endsWith('/api/oauth/userinfo')) return reply({ sub: MALLORY, name: 'Mallory', picture: PICTURE });
  if (url === `${ARCHIVE}installation`) return reply({ id: 9 });
  if (!url.startsWith(ARCHIVE) || init.headers.authorization !== 'Bearer ghs_short') return reply({}, 404);
  const path = url.slice(ARCHIVE.length);
  if (path === 'contents/catalog.json') return reply(CATALOG);
  if (path.startsWith('contents/games/')) return new Response('PNG', { headers: { 'content-type': 'application/vnd.github.raw+json' } });
  if (path.startsWith('releases?')) return reply([release('pop-v1.9-9', 109), release('pop-v1.5.3-160', 160), release('pop-v3-300', 300, { draft: true }), release('mine-v1-1', 201), release('other-v1-1', 301)]);
  if (path.startsWith('releases/assets/')) return new Response(null, { status: 302, headers: { location: FILE } });
  return reply({}, 404);
};

async function phone({ detail = GH(), sub = ALICE } = {}) {
  const w = world(platform);
  Object.assign(w.env, { OPEN_APPS: 'store', GAMES_REPOSITORY: 'HarithKavish/game-archive', GAMES_OWNER: ALICE });
  const { token } = await w.vault(sub, 'signIn', { name: 'Alice', picture: PICTURE });
  const cookie = `__Host-nexus=${await sign(w.env, 'session', { sub, token })}`;
  const c = detail && await w.vault(sub, 'connect', { provider: 'github', found: found({ detail }) });
  const ask = { app: 'store', challenge: await sha256(VERIFIER), state: STATE, device: 'Pixel 8' };
  const path = (over = {}) => `/apps/connect?${new URLSearchParams({ ...ask, ...over })}`;
  const allow = async (over = {}) => {
    const res = await w.send('/apps/allow', { cookie, form: { ...ask, ...over } });
    const text = await res.text();
    const link = /href="(intent:[^"]+)"/.exec(text)?.[1].replaceAll('&#38;', '&');
    return { res, text, link, code: link && new URLSearchParams(link.split('?')[1].split('#')[0]).get('code') };
  };
  const claim = (code, verifier = VERIFIER) => w.send('/v1/apps/claim', { method: 'POST', origin: null, body: JSON.stringify({ code, verifier }) });
  const as = (key, url, method = 'GET', body) => w.send(url, { method, origin: null, headers: { authorization: `Bearer ${key}` }, body: body && JSON.stringify(body) });
  const mint = (key, repo = 'HarithKavish/game-archive', contents = 'read') => as(key, '/v1/github/token', 'POST', { repositories: [repo], permissions: { contents } });
  return { ...w, w, c, cookie, path, allow, claim, as, mint, ask };
}

/** A phone that has been through the whole sign-in. */
async function signedIn(options) {
  const p = await phone(options);
  const { key } = await (await p.claim((await p.allow()).code)).json();
  return { ...p, key };
}

test('asked, allowed, claimed: the app gets a name, a picture and games, and no platform', async () => {
  const p = await phone();
  const page = await (await p.send(p.path(), { cookie: p.cookie })).text();
  assert.match(page, /Store on Pixel 8/);
  assert.match(page, /See your name and profile picture/);
  assert.match(page, /as <strong>Alice<\/strong>/);
  assert.equal((await p.vault(ALICE, 'overview')).agents.length, 0, 'looking must not allow anything');

  const { link, code } = await p.allow();
  assert.match(link, /^intent:\/\/connected\?code=[^#]+&state=s{22}#Intent;scheme=com\.harithkavish\.store;package=com\.harithkavish\.store;end$/);
  const { key } = await (await p.claim(code)).json();
  assert.deepEqual(await (await p.as(key, '/v1/me')).json(), { agent: 'Store on Pixel 8', person: { name: 'Alice', picture: PICTURE }, grants: [] });
  assert.equal((await p.mint(key)).status, 403, 'even though GitHub is connected');
  const home = await (await p.send('/', { cookie: p.cookie })).text();
  assert.match(home, /One of our own apps/);
  assert.doesNotMatch(home, /can do nothing/);
});

test('a code works once, only with the secret behind it, and only for five minutes', async () => {
  const p = await phone();
  const first = (await p.allow()).code;
  assert.equal((await p.claim(first, 'x'.repeat(43))).status, 400);
  assert.equal((await p.claim(first)).status, 400, 'a wrong guess uses it up');

  const second = (await p.allow()).code;
  assert.equal((await p.claim(second)).status, 200);
  assert.equal((await p.claim(second)).status, 400, 'used twice');

  const third = (await p.allow()).code;
  p.clock.t += 5 * 60_000;
  assert.equal((await p.claim(third)).status, 400, 'too late');
  for (const bad of [undefined, 'x', await sign(p.env, 'agent', { sub: ALICE, code: 'c' })]) assert.equal((await p.claim(bad)).status, 400);
  assert.equal((await p.vault(ALICE, 'overview')).agents.length, 1);
});

test('an older approval stops working once there is a newer one', async () => {
  const p = await phone();
  const old = (await p.allow()).code;
  const now = (await p.allow()).code;
  assert.equal((await p.claim(old)).status, 400);
  assert.equal((await p.claim(now)).status, 200, 'and the old one does not use up the new one');
});

test('neither the page nor the link holds the key, and no code is stored readably', async () => {
  const p = await phone();
  const { text, code } = await p.allow();
  assert.ok(!text.includes('nx_'));
  const inner = JSON.parse(Buffer.from(code.split('.')[1], 'base64url')).code;
  const stored = JSON.stringify(p.get(ALICE).db.prepare('SELECT * FROM meta').all());
  assert.ok(stored.includes('approval') && !stored.includes(inner));
});

test('only an app we list, with everything it must send', async () => {
  const p = await phone();
  for (const over of [{ app: 'other' }, { app: 'constructor' }, { challenge: 'short' }, { state: '' }, { state: 'a;package=evil;end-----' }]) {
    assert.equal((await p.send(p.path(over), { cookie: p.cookie })).status, 400);
    assert.equal((await p.allow(over)).res.status, 400);
  }
  await assert.rejects(p.vault(ALICE, 'allowApp', { app: 'constructor', challenge: 'c' }), { status: 400 });
});

test('another site cannot press Allow, and a stranger cannot either', async () => {
  const p = await phone();
  assert.equal((await p.send('/apps/allow', { cookie: p.cookie, form: p.ask, origin: 'https://evil.example' })).status, 403);
  assert.equal((await p.send('/apps/allow', { form: p.ask })).status, 303);
  assert.equal(p.get(ALICE).vault.meta('approval'), null);
  p.env.USERS = BOB;
  assert.equal((await p.claim((await sign(p.env, 'app', { sub: MALLORY, code: 'c' })))).status, 400);
});

test('no platform needs to be connected', async () => {
  const p = await signedIn({ detail: null });
  assert.equal((await p.as(p.key, '/v1/games')).status, 200);
});

test('someone who is not on the list can sign in to Store, and to nothing else', async () => {
  const p = await signedIn({ sub: MALLORY, detail: null });
  const get = async (path) => (await p.send(path, { cookie: p.cookie })).status;
  assert.equal(await get(p.path()), 200);
  const home = await (await p.send('/', { cookie: p.cookie })).text();
  assert.match(home, /Nexus itself is not open yet/);
  assert.doesNotMatch(home, /\/connect\/|\/agents\/add/);
  for (const path of ['/connect/github/installed', '/connect/github/callback?code=c&state=s']) assert.equal(await get(path), 403);
  for (const path of ['/connect/github', '/connect/neon', '/agents/add', '/agents/set', '/grants/add', '/connections/remove', '/pause']) {
    assert.equal((await p.send(path, { cookie: p.cookie, form: { name: 'x' } })).status, 403, path);
  }
  const seen = await p.vault(MALLORY, 'overview');
  assert.deepEqual([seen.agents.length, seen.connections.length], [1, 0]);

  assert.equal((await p.as(p.key, '/v1/me')).status, 200);
  assert.equal((await p.mint(p.key)).status, 401);
  assert.equal((await p.as(p.key, '/v1/proxy/neon/projects')).status, 401);
  // The way out, from the page and from the phone.
  assert.equal((await p.send('/agents/remove', { cookie: p.cookie, form: { id: seen.agents[0].id } })).status, 303);
  assert.equal((await p.as(p.key, '/v1/me')).status, 401);
});

test('taken off the list, their own agents stop and only Store goes on', async () => {
  const p = await signedIn();
  const made = await p.vault(ALICE, 'addAgent', { name: 'Mine' });
  const other = `nx_${await sign(p.env, 'agent', { sub: ALICE, ...made })}`;
  assert.equal((await p.as(other, '/v1/me')).status, 200);
  p.env.USERS = BOB;
  assert.equal((await p.as(other, '/v1/me')).status, 403);
  assert.equal((await p.as(p.key, '/v1/games')).status, 200);
  p.env.OPEN_APPS = '';
  assert.equal((await p.as(p.key, '/v1/games')).status, 401, 'an app that is not open follows the list');
  assert.equal((await p.send(p.path(), { cookie: p.cookie })).status, 200);
  assert.match(await (await p.send(p.path(), { cookie: p.cookie })).text(), /action="\/signin"/);
  const q = await phone();
  const { code } = await q.allow();
  Object.assign(q.env, { OPEN_APPS: '', USERS: BOB });
  assert.equal((await q.claim(code)).status, 400, 'nor between approving and claiming');
});

test('the owner sees every game, and others only the shared ones', async () => {
  const list = async (sub) => { const p = await signedIn({ sub, detail: null }); return (await (await p.as(p.key, '/v1/games')).json()).games; };
  assert.deepEqual((await list(ALICE)).map((g) => g.slug), ['pop', 'mine', 'nearly']);
  for (const sub of [BOB, MALLORY]) {
    const [game, ...rest] = await list(sub);
    assert.equal(rest.length, 0);
    assert.deepEqual([game.slug, game.icon], ['pop', '/v1/games/pop/icon']);
    assert.deepEqual(game.build, { version: '1.5.3', version_code: 160, size: 7, notes: 'Notes', file: '/v1/games/pop/apk/160' });
  }
});

test('a file opens only for someone who may have that game, by an address without our token', async () => {
  const p = await signedIn({ sub: MALLORY, detail: null });
  const icon = await p.as(p.key, '/v1/games/pop/icon');
  assert.deepEqual([icon.status, icon.headers.get('content-type'), await icon.text()], [200, 'image/png', 'PNG']);
  const apk = await p.as(p.key, '/v1/games/pop/apk/160');
  assert.deepEqual([apk.status, apk.headers.get('location')], [302, FILE]);
  // Someone else's game, by name or by hiding its number behind a shared one.
  for (const path of ['mine/icon', 'mine/apk/201', 'pop/apk/201', 'pop/apk/300', 'pop/apk/999', 'nearly/icon']) {
    assert.equal((await p.as(p.key, `/v1/games/${path}`)).status, 404, path);
  }
  const owner = await signedIn();
  assert.equal((await owner.as(owner.key, '/v1/games/mine/apk/201')).status, 302);
});

test('Nexus reads the games as itself, with a token for that one repository', async () => {
  const p = await signedIn({ sub: MALLORY, detail: null });
  for (let n = 0; n < 2; n++) await p.as(p.key, '/v1/games');
  const minted = p.calls.filter((c) => c.url.endsWith('/access_tokens'));
  assert.equal(minted.length, 1, 'one token serves until it is nearly over');
  assert.equal(minted[0].url, 'https://api.github.com/app/installations/9/access_tokens');
  assert.deepEqual(JSON.parse(minted[0].init.body), { repositories: ['game-archive'], permissions: { contents: 'read' } });
  p.clock.t += 56 * 60_000;
  await p.as(p.key, '/v1/games');
  assert.equal(p.calls.filter((c) => c.url.endsWith('/access_tokens')).length, 2);
});

test('an ordinary agent has no games, and no name or picture either', async () => {
  const p = await signedIn();
  const made = await p.vault(ALICE, 'addAgent', { name: 'Mine' });
  const key = `nx_${await sign(p.env, 'agent', { sub: ALICE, ...made })}`;
  for (const path of ['/v1/games', '/v1/games/pop/icon', '/v1/games/pop/apk/160']) {
    assert.equal((await p.as(key, path)).status, 403);
    assert.equal((await p.send(path)).status, 401);
  }
  assert.deepEqual(await (await p.as(key, '/v1/me')).json(), { agent: 'Mine', grants: [] });
});

test('someone signed in from before pictures were kept signs in once more', async () => {
  const p = await phone();
  p.get(ALICE).db.exec("DELETE FROM meta WHERE k = 'picture'");
  assert.match(await (await p.send(p.path(), { cookie: p.cookie })).text(), /action="\/signin"/);
});

test('signing in on the way comes back to the question, and goes nowhere else', async () => {
  const p = await phone();
  const out = await (await p.send(p.path())).text();
  const next = /name="next" value="([^"]+)"/.exec(out)[1].replaceAll('&#38;', '&');
  const signIn = async (to) => {
    const start = await p.send('/signin', { form: { next: to } });
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const end = await p.send(`/signin/callback?code=c&state=${state}`, { cookie: cookies(start) });
    return end;
  };
  const back = await signIn(next);
  assert.equal(back.headers.get('location'), p.path());
  assert.match(await (await p.send(p.path(), { cookie: cookies(back) })).text(), /as <strong>Mallory/);
  // Someone who is not on the list has no other way in, whatever they ask to come back to.
  for (const to of ['https://evil.example/', '//evil.example', '/erase', '/apps/connect/../erase?x', '', '/apps/connect?app=other', p.path({ state: '' })]) {
    const res = await signIn(to);
    assert.deepEqual([res.status, res.headers.get('location')], [403, null], to);
  }
  p.env.USERS = MALLORY;
  for (const to of ['https://evil.example/', '//evil.example', '/erase', '/apps/connect/../erase?x', '']) assert.equal((await signIn(to)).headers.get('location'), '/');
});

test('the Account hears which app someone came from, and nothing else about it', async () => {
  const p = await phone();
  const from = async (next) => new URL((await p.send('/signin', { form: { next } })).headers.get('location')).searchParams;
  const store = await from(p.path());
  assert.equal(store.get('from'), 'store');
  assert.ok(![...store.values()].some((v) => v.includes(STATE) || v.includes('Pixel')));
  for (const next of ['', '/', '/apps/connect?app=other', p.path({ state: '' }), 'https://evil.example/?app=store']) assert.equal((await from(next)).get('from'), null, next);
  p.env.OPEN_APPS = '';
  assert.equal((await from(p.path())).get('from'), null, 'an app that is not open');
});

test('two phones of one kind get names of their own, and one can leave without the other', async () => {
  const p = await phone();
  const keys = [];
  for (let i = 0; i < 2; i++) keys.push((await (await p.claim((await p.allow({ device: '<b>Pixel 8' })).code)).json()).key);
  assert.deepEqual((await p.vault(ALICE, 'overview')).agents.map((a) => a.name), ['Store on bPixel 8', 'Store on bPixel 8 2']);
  assert.equal((await p.as(keys[0], '/v1/me', 'DELETE')).status, 200);
  assert.equal((await p.as(keys[0], '/v1/games')).status, 401);
  assert.equal((await p.as(keys[1], '/v1/games')).status, 200);
  const left = await p.vault(ALICE, 'overview');
  assert.deepEqual([left.agents.length, left.agents[0].app], [1, 'store']);
  assert.equal(p.get(ALICE).db.prepare("SELECT COUNT(*) n FROM meta WHERE k LIKE 'app:%'").get().n, 1, 'and leaves nothing behind');
});

test('stopping the app in Nexus stops the phone', async () => {
  const p = await signedIn();
  const [{ id }] = (await p.vault(ALICE, 'overview')).agents;
  await p.vault(ALICE, 'setAgent', { id, status: 'stopped' });
  for (const path of ['/v1/me', '/v1/games', '/v1/games/pop/apk/160']) assert.equal((await p.as(p.key, path)).status, 403);
});
