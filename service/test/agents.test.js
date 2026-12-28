// What an agent can and cannot do, and that a platform credential never reaches one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sign } from '../src/crypto.js';
import { allowsCall, covers, plainPath } from '../src/catalogue.js';
import { ALICE, found, reply, world } from './helpers.js';

async function agentOn(provider, capability, resources, { platform, detail, secret, days } = {}) {
  const w = world(platform);
  await w.vault(ALICE, 'signIn', { name: 'Alice' });
  const c = await w.vault(ALICE, 'connect', { provider, found: found({ ...(detail && { detail }), ...(secret && { secret }) }) });
  const a = await w.vault(ALICE, 'addAgent', { name: 'helper' });
  const g = await w.vault(ALICE, 'grant', { agent: a.id, connection: c.id, capability, resources, days });
  const headers = { authorization: `Bearer nx_${await sign(w.env, 'agent', { sub: ALICE, id: a.id, secret: a.secret })}` };
  const token = (body) => w.send('/v1/github/token', { method: 'POST', headers, body: JSON.stringify(body) });
  return { ...w, c, a, g, headers, token };
}
const GH = { user: { id: 7, login: 'me' }, checked: Date.UTC(2027, 0, 2), installations: [{ id: 5, owner: 'Me', repositories: 'all' }] };
const mint = (url) => (url.endsWith('/access_tokens') ? reply({ token: 'ghs_short', expires_at: 'soon', permissions: { contents: 'read' } }) : reply({}, 404));

test('GitHub: a token for exactly what was allowed', async () => {
  const w = await agentOn('github', 'contents:read', ['me/app'], { platform: mint, detail: GH });
  const res = await w.token({ repositories: ['me/app'], permissions: { contents: 'read' } });
  assert.equal((await res.json()).token, 'ghs_short');
  const sent = w.calls.at(-1);
  assert.equal(sent.url, 'https://api.github.com/app/installations/5/access_tokens');
  assert.deepEqual(JSON.parse(sent.init.body), { repositories: ['app'], permissions: { contents: 'read' } });
});

test('GitHub: nothing beyond the grant, and nothing is even asked of GitHub', async () => {
  const w = await agentOn('github', 'contents:read', ['me/app'], { platform: mint, detail: GH });
  for (const body of [
    { repositories: ['me/app'], permissions: { contents: 'write' } },
    { repositories: ['me/other'], permissions: { contents: 'read' } },
    { repositories: ['me/app', 'me/other'], permissions: { contents: 'read' } },
    { repositories: ['me/app'], permissions: { contents: 'read', administration: 'write' } },
  ]) assert.equal((await w.token(body)).status, 403);
  for (const body of [{}, { repositories: [], permissions: { contents: 'read' } }, { repositories: ['me/app'], permissions: {} }, { repositories: ['me/app', 'you/app'], permissions: { contents: 'read' } }]) assert.equal((await w.token(body)).status, 400);
  assert.equal(w.calls.length, 0);
});

test('GitHub: an organisation you do not administer cannot be lent out', async () => {
  const platform = (url) => {
    if (url.includes('/login/oauth/access_token')) return reply({ access_token: 'ghu' });
    if (url === 'https://api.github.com/user') return reply({ id: 7, login: 'me' });
    if (url.includes('/user/installations')) return reply({ installations: [
      { id: 1, account: { id: 7, login: 'me' }, target_type: 'User' }, { id: 2, account: { id: 8, login: 'friend' }, target_type: 'User' },
      { id: 3, account: { id: 9, login: 'admin-org' }, target_type: 'Organization' }, { id: 4, account: { id: 10, login: 'member-org' }, target_type: 'Organization' }] });
    if (url.endsWith('/orgs/admin-org')) return reply({ state: 'active', role: 'admin' });
    if (url.endsWith('/orgs/member-org')) return reply({ state: 'active', role: 'member' });
    return reply({}, 404);
  };
  const { github } = await import('../src/providers/github.js');
  const w = world(platform);
  const f = await github.exchange({ env: w.env, now: () => 0, fetch: async (u) => platform(String(u)) }, { code: 'c', verifier: 'v' });
  assert.deepEqual(f.detail.installations.map((i) => i.owner), ['me', 'admin-org']);
});

test('GitHub: losing an organisation takes effect within a day', async () => {
  const platform = (url) => (url.includes('/user/installations') ? reply({ installations: [] }) : mint(url));
  const w = await agentOn('github', 'contents:read', ['me/app'], { platform, detail: GH });
  const ask = () => w.token({ repositories: ['me/app'], permissions: { contents: 'read' } });
  assert.equal((await ask()).status, 200);
  w.clock.t += 25 * 3600_000;
  assert.equal((await ask()).status, 409);
});

test('GitHub: taking a permission back while GitHub answers still stops the token', async () => {
  let w;
  const platform = async (url) => { await w.vault(ALICE, 'revoke', { id: w.g.id }); return mint(url); };
  w = await agentOn('github', 'contents:read', ['me/app'], { platform, detail: GH });
  const res = await w.token({ repositories: ['me/app'], permissions: { contents: 'read' } });
  assert.equal(res.status, 403);
  assert.ok(!(await res.text()).includes('ghs_short'));
});

test('Cloudflare: Nexus makes the call, and the agent never sees the credential', async () => {
  const w = await agentOn('cloudflare', 'dns:read', ['zone1'], { platform: () => reply({ result: ['a record'] }) });
  const res = await w.send('/v1/proxy/cloudflare/zones/zone1/dns_records?per_page=5', { headers: w.headers });
  assert.deepEqual(await res.json(), { result: ['a record'] });
  assert.equal(w.calls[0].url, 'https://api.cloudflare.com/client/v4/zones/zone1/dns_records?per_page=5');
  assert.equal(w.calls[0].init.headers.get('authorization'), 'Bearer PLATFORM-SECRET');
  assert.equal(w.calls[0].init.redirect, 'manual');
  assert.ok(!JSON.stringify([...res.headers]).includes('PLATFORM-SECRET'));
});

test('Cloudflare: other zones, other verbs and other paths are refused', async () => {
  const w = await agentOn('cloudflare', 'dns:read', ['zone1'], { platform: () => reply({}) });
  const status = async (path, method = 'GET') => (await w.send(`/v1/proxy/cloudflare${path}`, { method, headers: w.headers })).status;
  assert.equal(await status('/zones/zone2/dns_records'), 403);
  assert.equal(await status('/zones'), 403);                       // everything needs *
  assert.equal(await status('/zones/zone1/dns_records', 'POST'), 403);
  assert.equal(await status('/zones/zone1/../../user/tokens'), 403);
  assert.equal(await status('/zones/zone1/%2e%2e/zone2'), 403);
  assert.equal(await status('/zones/zone1%2f..%2fzone2/dns_records'), 403);
  assert.equal(await status('/accounts/a/cfd_tunnel/t/token'), 403);
  assert.equal(w.calls.length, 0);
});

test('a redirect from a platform is not followed or passed on', async () => {
  const w = await agentOn('cloudflare', 'dns:read', ['*'], { platform: () => new Response(null, { status: 302, headers: { location: 'https://evil.example' } }) });
  const res = await w.send('/v1/proxy/cloudflare/zones', { headers: w.headers });
  assert.equal(res.status, 502);
  assert.equal(res.headers.get('location'), null);
});

test('Vercel: stays in the connected team and never shows variable values', async () => {
  const platform = () => reply({ envs: [{ key: 'DB_URL', value: 'postgres://secret', type: 'plain' }], env: { nested: [{ key: 'K', value: 'secret2', decrypted: true }] } });
  const w = await agentOn('vercel', 'env_names:read', ['*'], { platform, detail: { team: 'team_a' } });
  const res = await w.send('/v1/proxy/vercel/v10/projects/p/env?teamId=team_b&slug=other', { headers: w.headers });
  const text = await res.text();
  assert.ok(text.includes('DB_URL') && !text.includes('secret'));
  assert.equal(w.calls[0].url, 'https://api.vercel.com/v10/projects/p/env?teamId=team_a');
  assert.equal((await w.send('/v1/proxy/vercel/v10/projects/p/env?decrypt=true', { headers: w.headers })).status, 403);
});

test('GitHub cannot be reached through the call route', async () => {
  const w = await agentOn('github', 'contents:read', ['*'], { detail: GH });
  assert.equal((await w.send('/v1/proxy/github/user', { headers: w.headers })).status, 404);
});

test('stopping, pausing, expiry and disconnecting each cut an agent off', async () => {
  const go = (w) => w.send('/v1/proxy/cloudflare/zones', { headers: w.headers }).then((r) => r.status);
  const fresh = () => agentOn('cloudflare', 'dns:read', ['*'], { platform: () => reply({}), days: 1 });
  let w = await fresh(); assert.equal(await go(w), 200);
  await w.vault(ALICE, 'setAgent', { id: w.a.id, status: 'stopped' }); assert.equal(await go(w), 403);
  w = await fresh(); await w.vault(ALICE, 'pause', { paused: true }); assert.equal(await go(w), 403);
  await w.vault(ALICE, 'pause', { paused: false }); assert.equal(await go(w), 200);
  w.clock.t += 86_400_001; assert.equal(await go(w), 403);
  w = await fresh(); await w.vault(ALICE, 'disconnect', { id: w.c.id }); assert.equal(await go(w), 403);
  w = await fresh(); await w.vault(ALICE, 'removeAgent', { id: w.a.id }); assert.equal(await go(w), 401);
});

test('a made-up key never reaches a vault', async () => {
  const w = world();
  for (const authorization of ['', 'Bearer nx_a.b.c', 'Bearer nx_1.e30.AAAA', 'Basic x']) assert.equal((await w.send('/v1/me', { headers: { authorization } })).status, 401);
  // Signed here, but as something else.
  const session = await sign(w.env, 'session', { sub: ALICE, id: 'x', secret: 'y' });
  assert.equal((await w.send('/v1/me', { headers: { authorization: `Bearer nx_${session}` } })).status, 401);
  assert.equal(w.vaults.size, 0);
});

const expiring = { access: 'old', refresh: 'r1', expires: Date.UTC(2027, 0, 2) };
test('an expiring credential is refreshed once, however many ask', async () => {
  let refreshes = 0;
  const platform = async (url) => {
    if (!url.endsWith('/oauth2/token')) return reply({});
    refreshes++; await new Promise((r) => setTimeout(r, 10));
    return reply({ access_token: 'new', refresh_token: 'r2', expires_in: 3600 });
  };
  const w = await agentOn('cloudflare', 'dns:read', ['*'], { platform, secret: expiring });
  await Promise.all([1, 2, 3, 4].map(() => w.send('/v1/proxy/cloudflare/zones', { headers: w.headers })));
  assert.equal(refreshes, 1);
  assert.equal(w.calls.at(-1).init.headers.get('authorization'), 'Bearer new');
});

test('a platform outage does not end a connection; a refusal does', async () => {
  let status = 503;
  const w = await agentOn('cloudflare', 'dns:read', ['*'], { platform: () => reply({}, status), secret: expiring });
  const go = () => w.send('/v1/proxy/cloudflare/zones', { headers: w.headers });
  const state = async () => (await w.vault(ALICE, 'overview')).connections[0].status;
  assert.equal((await go()).status, 502); assert.equal(await state(), 'active');
  status = 400;
  assert.equal((await go()).status, 409); assert.equal(await state(), 'reconnect');
});

test('two connections that both fit are never guessed between', async () => {
  const w = await agentOn('cloudflare', 'dns:read', ['*'], { platform: () => reply({}) });
  const c2 = await w.vault(ALICE, 'connect', { provider: 'cloudflare', found: found({ externalId: 'x2' }) });
  await w.vault(ALICE, 'grant', { agent: w.a.id, connection: c2.id, capability: 'dns:read', resources: ['*'] });
  assert.equal((await w.send('/v1/proxy/cloudflare/zones', { headers: w.headers })).status, 409);
  assert.equal((await w.send('/v1/proxy/cloudflare/zones', { headers: { ...w.headers, 'x-nexus-connection': c2.id } })).status, 200);
});

test('every use and every refusal is in the history', async () => {
  const w = await agentOn('cloudflare', 'dns:read', ['zone1'], { platform: () => reply({}) });
  await w.send('/v1/proxy/cloudflare/zones/zone1', { headers: w.headers });
  await w.send('/v1/proxy/cloudflare/zones/zone2', { headers: w.headers });
  const [b, a] = (await w.vault(ALICE, 'overview')).audit;
  assert.deepEqual([a.target, a.outcome, b.target, b.outcome], ['GET /zones/zone1', 'ok', 'GET /zones/zone2', 'refused']);
});

test('the small rules', () => {
  assert.ok(covers(['me/*'], 'Me/App') && !covers(['me/*'], 'me2/app') && !covers(['a'], null) && covers(['*'], null));
  assert.ok(plainPath('/a/b.c') && !plainPath('/a/../b') && !plainPath('/a//b') && !plainPath('/a%2fb') && !plainPath('/a?b') && !plainPath('a'));
  assert.ok(!allowsCall({ capability: 'constructor', resources: ['*'] }, 'cloudflare', 'GET', '/zones'));
});

test('a signed key with the wrong secret is refused', async () => {
  const w = await agentOn('cloudflare', 'dns:read', ['*'], { platform: () => reply({}) });
  // Properly signed and naming a real agent, but not the secret that agent holds.
  const authorization = `Bearer nx_${await sign(w.env, 'agent', { sub: ALICE, id: w.a.id, secret: 'another-secret' })}`;
  assert.equal((await w.send('/v1/me', { headers: { authorization } })).status, 401);
  assert.equal((await w.send('/v1/proxy/cloudflare/zones', { headers: { authorization } })).status, 401);
});

test('disconnecting revokes at the platform even when the stored token has expired', async () => {
  const platform = (url) => (url.includes('/login/oauth/access_token') ? reply({ access_token: 'fresh', refresh_token: 'r2', expires_in: 28800 }) : reply({}, 204));
  const w = await agentOn('github', 'contents:read', ['me/app'], { platform, detail: GH, secret: expiring });
  await w.vault(ALICE, 'disconnect', { id: w.c.id });
  const last = w.calls.at(-1);
  assert.equal(last.init.method, 'DELETE');
  assert.equal(JSON.parse(last.init.body).access_token, 'fresh');
  assert.equal((await w.vault(ALICE, 'overview')).audit[0].outcome, 'ok');
});

test('disconnecting works here even when the platform is down', async () => {
  const w = await agentOn('cloudflare', 'dns:read', ['*'], { platform: () => reply({}, 503), secret: expiring });
  await w.vault(ALICE, 'disconnect', { id: w.c.id });
  const o = await w.vault(ALICE, 'overview');
  assert.deepEqual([o.connections, o.grants], [[], []]);
  assert.match(o.audit[0].outcome, /did not confirm/);
});
