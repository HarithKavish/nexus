// Our phone apps: approved by the person, for one thing, and only the app that asked gets the key.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256, sign } from '../src/crypto.js';
import { ALICE, BOB, MALLORY, cookies, found, reply, world } from './helpers.js';

const VERIFIER = 'v'.repeat(43);
const STATE = 's'.repeat(22);
const GH = (owner = 'HarithKavish') => ({ user: { id: 7, login: owner }, checked: Date.UTC(2027, 0, 2), installations: [{ id: 5, owner, repositories: 'all' }] });
const platform = (url) => {
  if (url.endsWith('/access_tokens')) return reply({ token: 'ghs_short', expires_at: '2027-01-02T01:00:00Z', permissions: { contents: 'read' } });
  if (url.endsWith('/api/oauth/token')) return reply({ access_token: 't' });
  if (url.endsWith('/api/oauth/userinfo')) return reply({ sub: ALICE, name: 'Alice' });
  return reply({}, 404);
};

async function phone({ detail = GH(), sub = ALICE } = {}) {
  const w = world(platform);
  const { token } = await w.vault(sub, 'signIn', { name: 'Alice' });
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

test('asked, allowed, claimed: the app reads its one repository and nothing else', async () => {
  const p = await phone();
  const page = await (await p.send(p.path(), { cookie: p.cookie })).text();
  assert.match(page, /Store on Pixel 8/);
  assert.match(page, /HarithKavish\/game-archive/);
  assert.equal((await p.vault(ALICE, 'overview')).agents.length, 0, 'looking must not allow anything');

  const { link, code } = await p.allow();
  assert.match(link, /^intent:\/\/connected\?code=[^#]+&state=s{22}#Intent;scheme=com\.harithkavish\.store;package=com\.harithkavish\.store;end$/);
  const { key } = await (await p.claim(code)).json();
  assert.equal((await (await p.mint(key)).json()).token, 'ghs_short');
  assert.equal((await p.mint(key, 'HarithKavish/store')).status, 403);
  assert.equal((await p.mint(key, 'HarithKavish/game-archive', 'write')).status, 403);
  assert.equal((await p.vault(ALICE, 'overview')).agents[0].name, 'Store on Pixel 8');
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

test('someone taken off the list between approving and claiming gets nothing', async () => {
  const p = await phone();
  const { code } = await p.allow();
  p.env.USERS = BOB;
  assert.equal((await p.claim(code)).status, 400);
});

test('without a connection that reaches the repository, it says so and allows nothing', async () => {
  for (const detail of [null, GH('Someone')]) {
    const p = await phone({ detail });
    const res = await p.send(p.path(), { cookie: p.cookie });
    assert.equal(res.status, 409);
    assert.match(await res.text(), /Connect GitHub first/);
    assert.equal((await p.allow()).res.status, 409);
  }
});

test('disconnecting GitHub between approving and claiming leaves no agent behind', async () => {
  const p = await phone();
  const { code } = await p.allow();
  await p.vault(ALICE, 'disconnect', { id: p.c.id });
  assert.equal((await p.claim(code)).status, 404);
  assert.equal((await p.vault(ALICE, 'overview')).agents.length, 0);
});

test('signing in on the way comes back to the question, and goes nowhere else', async () => {
  const p = await phone();
  const out = await (await p.send(p.path())).text();
  const next = /name="next" value="([^"]+)"/.exec(out)[1].replaceAll('&#38;', '&');
  const signIn = async (to) => {
    const start = await p.send('/signin', { form: { next: to } });
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const end = await p.send(`/signin/callback?code=c&state=${state}`, { cookie: cookies(start) });
    return end.headers.get('location');
  };
  assert.equal(await signIn(next), p.path());
  for (const to of ['https://evil.example/', '//evil.example', '/erase', '/apps/connect/../erase?x', '']) assert.equal(await signIn(to), '/');
});

test('two phones of one kind get names of their own, and one can leave without the other', async () => {
  const p = await phone();
  const keys = [];
  for (let i = 0; i < 2; i++) keys.push((await (await p.claim((await p.allow({ device: '<b>Pixel 8' })).code)).json()).key);
  assert.deepEqual((await p.vault(ALICE, 'overview')).agents.map((a) => a.name), ['Store on bPixel 8', 'Store on bPixel 8 2']);
  assert.equal((await p.as(keys[0], '/v1/me', 'DELETE')).status, 200);
  assert.equal((await p.mint(keys[0])).status, 401);
  assert.equal((await p.mint(keys[1])).status, 200);
  const left = await p.vault(ALICE, 'overview');
  assert.deepEqual([left.agents.length, left.grants.length], [1, 1]);
});

test('stopping the app in Nexus stops the phone', async () => {
  const p = await phone();
  const { key } = await (await p.claim((await p.allow()).code)).json();
  await p.vault(ALICE, 'setAgent', { id: (await p.vault(ALICE, 'overview')).agents[0].id, status: 'stopped' });
  assert.equal((await p.mint(key)).status, 403);
});
