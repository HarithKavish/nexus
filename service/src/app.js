// Nexus: who may use what, on whose behalf.
//
// The HarithKavish Account says who a person is; Nexus never sees a password or a passkey. Here a
// person connects their platforms and decides what each of their agents may do with them.
//
//   pages   /                      for people, with a session cookie
//           /apps/connect            where our phone apps send people to approve them
//   apps    /v1/apps/claim           an approved app collects its agent key
//           /v1/games               the games its person may have, and their files
//   agents  /v1/me /v1/github/token /v1/proxy/<platform>/<path>   with an agent key

import { openApp, readAsk, returnLink } from './apps.js';
import { provider } from './catalogue.js';
import { random, same, sha256, sign, unsign } from './crypto.js';
import { gameFile, listGames } from './games.js';
import { appAllowed, askApp, guestHome, home, message, newKey, signedOut } from './pages.js';
import { adapter } from './providers/index.js';
import { Refused } from './refused.js';
import { SESSION_MS } from './vault.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SESSION = '__Host-nexus';
const FLOW = '__Host-nexus-flow';       // one sign-in or connection in progress
const FLOW_MS = 10 * 60_000;
const BODY_LIMIT = 10 * 1024 * 1024;

const cookie = (name, value, seconds) => `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${seconds}`;
const readCookie = (request, name) => (request.headers.get('cookie') || '').split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
const go = (to, cookies = []) => { const h = new Headers({ location: to }); cookies.forEach((c) => h.append('set-cookie', c)); return new Response(null, { status: 303, headers: h }); };
const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

const allowed = (env, sub) => env.SIGNUPS === 'open' || String(env.USERS || '').split(',').map((s) => s.trim()).includes(sub);

/** What someone may press who is only here for one of our apps. */
const GUEST_POSTS = new Set(['/signout', '/apps/allow', '/agents/remove', '/erase']);
const notOpen = () => new Refused(403, 'not_open', 'Nexus itself is not open yet. You can use it only to sign in to our apps.');

/** @param {{vault: (sub: string, method: string, args?: object) => Promise<any>, fetch: typeof fetch, now?: () => number}} deps */
export function createApp(env, { vault, fetch, now = Date.now }) {
  const ctx = { env, fetch, now };

  async function person(request) {
    const s = await unsign(env, 'session', readCookie(request, SESSION));
    // Checked on every request, so removing someone from USERS takes effect at once.
    // Anyone else is a guest: here for one of our open apps, and shown nothing but that.
    if (!s || !UUID.test(s.sub) || !(allowed(env, s.sub) || env.OPEN_APPS)) return null;
    try { return (await vault(s.sub, 'checkSession', { token: s.token })) ? { ...s, guest: !allowed(env, s.sub) } : null; } catch (e) { if (e.status === 401) return null; throw e; }
  }

  async function begin(flow) {
    const state = random();
    const verifier = random(48);
    const value = await sign(env, 'flow', { ...flow, state, verifier, until: now() + FLOW_MS });
    return { state, challenge: await sha256(verifier), cookies: [cookie(FLOW, value, FLOW_MS / 1000)] };
  }

  async function finish(request, url, kind) {
    const flow = await unsign(env, 'flow', readCookie(request, FLOW));
    if (!flow || flow.kind !== kind || flow.until < now() || !same(flow.state, url.searchParams.get('state') || '')) throw new Refused(400, 'state', 'This link has expired or was not started here. Try again.');
    if (url.searchParams.get('error') || !url.searchParams.get('code')) throw new Refused(400, 'cancelled', 'Nothing was connected.');
    return flow;
  }

  // --- signing in, through the Account --------------------------------------------------------

  const signInCallback = `${env.ORIGIN}/signin/callback`;

  async function startSignIn(next) {
    // Back to an app's question at most, and never to another site.
    const back = /^\/apps\/connect\?[\w=&%.+-]{1,600}$/.test(next) ? next : '/';
    const f = await begin({ kind: 'signin', next: back });
    const u = new URL('/oauth/authorize', env.ACCOUNT_ORIGIN);
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: 'nexus', redirect_uri: signInCallback, state: f.state, code_challenge: f.challenge, code_challenge_method: 'S256' })) u.searchParams.set(k, v);
    // Someone the Account sends an invite to first comes back days later, when this sign-in is
    // over. So it is told which app they came from: a fixed word, and never part of the request.
    const ask = back !== '/' && readAsk(new URLSearchParams(back.split('?')[1]));
    if (ask && openApp(env, ask.app)) u.searchParams.set('from', ask.app);
    return go(u.toString(), f.cookies);
  }

  async function endSignIn(request, url) {
    const flow = await finish(request, url, 'signin');
    const account = async (path, init) => {
      let res;
      try { res = await fetch(new URL(path, env.ACCOUNT_ORIGIN).toString(), { redirect: 'manual', ...init }); } catch { res = null; }
      if (!res?.ok) throw new Refused(502, 'account', 'The Account could not confirm who you are. Try again.');
      return res.json();
    };
    const t = await account('/api/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'nexus', client_secret: env.ACCOUNT_CLIENT_SECRET, code: url.searchParams.get('code'), redirect_uri: signInCallback, code_verifier: flow.verifier }).toString() });
    const who = await account('/api/oauth/userinfo', { headers: { authorization: `Bearer ${t.access_token}` } });
    if (!UUID.test(who.sub || '')) throw new Refused(502, 'account', 'The Account sent an answer Nexus could not read.');
    const ask = flow.next?.startsWith('/apps/connect?') && readAsk(new URLSearchParams(flow.next.split('?')[1]));
    if (!allowed(env, who.sub) && !(ask && openApp(env, ask.app))) return message('Nexus is not open yet', `You are signed in, but this account is not on the list. Your account ID is ${who.sub}`, 403, [cookie(FLOW, '', 0)]);
    const { token } = await vault(who.sub, 'signIn', { name: who.name, picture: who.picture });
    return go(flow.next || '/', [cookie(FLOW, '', 0), cookie(SESSION, await sign(env, 'session', { sub: who.sub, token }), SESSION_MS / 1000)]);
  }

  // --- pages ----------------------------------------------------------------------------------

  async function pages(request, url) {
    const path = url.pathname;
    if (request.method === 'GET' && path === '/signin/callback') return endSignIn(request, url);

    const post = request.method === 'POST';
    // Sibling subdomains are "same site" to a cookie, so the origin is what proves a form is ours.
    if (post && request.headers.get('origin') !== env.ORIGIN) throw new Refused(403, 'origin', 'That request did not come from Nexus.');
    if (post && path === '/signin') return startSignIn(String((await request.formData().catch(() => null))?.get('next') || ''));

    const me = await person(request);
    const ask = !post && path === '/apps/connect' ? readAsk(url.searchParams) : null;
    if (!me && ask) return signedOut(ask);
    if (!me) return path === '/' ? signedOut() : go('/');
    const mine = (method, args) => vault(me.sub, method, args);

    if (!post) {
      if (path === '/') return (me.guest ? guestHome : home)(await mine('overview'), env);
      if (path === '/apps/connect') {
        if (!ask) throw new Refused(400, 'app', 'This link is not complete. Start again in the app.');
        if (me.guest && !openApp(env, ask.app)) throw notOpen();
        const { name, picture } = await mine('overview');
        // Someone still signed in from before Nexus kept pictures signs in once more, to bring theirs.
        return picture === null ? signedOut(ask) : askApp(ask, name);
      }
      if (me.guest) throw notOpen();
      const m = /^\/connect\/([a-z]+)\/callback$/.exec(path);
      if (m && provider(m[1]) && adapter(m[1]).exchange) {
        const flow = await finish(request, url, `connect:${m[1]}`);
        // The person who started must be the person who finishes, or one could be handed
        // another's connection.
        if (!same(flow.sub, me.sub)) throw new Refused(403, 'state', 'You signed in as someone else in between. Start again.');
        const found = await adapter(m[1]).exchange(ctx, { code: url.searchParams.get('code'), verifier: flow.verifier });
        await mine('connect', { provider: m[1], found });
        return go('/', [cookie(FLOW, '', 0)]);
      }
      // GitHub sends people here after installing the app. Its installation_id can be forged,
      // so it is ignored: the list is read again as the signed-in person.
      if (path === '/connect/github/installed') {
        for (const c of (await mine('overview')).connections) if (c.provider === 'github' && c.status === 'active') await mine('refreshConnection', { id: c.id });
        return go('/');
      }
      throw new Refused(404, 'page', 'There is no such page.');
    }

    if (Number(request.headers.get('content-length') || 0) > 65536) throw new Refused(413, 'size', 'That is too large.');
    // Text only: an uploaded file, or a missing ID, then reads as "no such thing" and not as a crash.
    const f = { id: '', agent: '', ...Object.fromEntries([...await request.formData()].filter(([, v]) => typeof v === 'string')) };
    if (me.guest && !GUEST_POSTS.has(path)) throw notOpen();
    const m = /^\/connect\/([a-z]+)$/.exec(path);
    if (m && provider(m[1])) {
      const a = adapter(m[1]);
      if (!a.configured(env)) throw new Refused(503, 'setup', `${provider(m[1]).name} is not set up in Nexus yet.`);
      if (a.fromForm) { await mine('connect', { provider: m[1], found: await a.fromForm(ctx, f) }); return go('/'); }
      const flow = await begin({ kind: `connect:${m[1]}`, sub: me.sub });
      return go(a.start(ctx, flow), flow.cookies);
    }
    switch (path) {
      case '/signout': await mine('signOut', { token: me.token }); return go('/', [cookie(SESSION, '', 0)]);
      case '/connections/refresh': await mine('refreshConnection', { id: f.id }); break;
      case '/connections/remove': await mine('disconnect', { id: f.id }); break;
      case '/agents/add': {
        const a = await mine('addAgent', { name: f.name });
        return newKey(f.name, `nx_${await sign(env, 'agent', { sub: me.sub, id: a.id, secret: a.secret })}`);
      }
      case '/agents/set': await mine('setAgent', { id: f.id, status: f.status }); break;
      case '/agents/remove': await mine('removeAgent', { id: f.id }); break;
      case '/grants/add': {
        const [connection, capability] = String(f.permission || '').split('|');
        await mine('grant', { agent: f.agent, connection, capability, resources: String(f.resources || '').split(/[\s,]+/), days: f.days });
        break;
      }
      case '/grants/remove': await mine('revoke', { id: f.id }); break;
      case '/apps/allow': {
        const a = readAsk(new URLSearchParams(f));
        if (!a) throw new Refused(400, 'app', 'This link is not complete. Start again in the app.');
        if (me.guest && !openApp(env, a.app)) throw notOpen();
        const { code } = await mine('allowApp', a);
        return appAllowed(a.app, returnLink(a.app, { code: await sign(env, 'app', { sub: me.sub, app: a.app, code }), state: a.state }));
      }
      case '/pause': await mine('pause', { paused: f.paused === 'yes' }); break;
      case '/erase':
        if (f.confirm !== 'delete') throw new Refused(400, 'confirm', 'Type "delete" to confirm. Nothing was deleted.');
        await mine('erase'); return go('/', [cookie(SESSION, '', 0)]);
      default: throw new Refused(404, 'page', 'There is no such page.');
    }
    return go('/');
  }

  // --- agents ---------------------------------------------------------------------------------

  /** An approved app trades its one-time code for its key. */
  async function claim(request) {
    const body = await request.json().catch(() => null);
    const from = typeof body?.code === 'string' && await unsign(env, 'app', body.code);
    if (!from || !(allowed(env, from.sub) || openApp(env, from.app))) throw new Refused(400, 'code', 'This approval is not valid. Start again in the app.');
    const a = await vault(from.sub, 'claimApp', { code: from.code, verifier: String(body.verifier || '') });
    return json({ key: `nx_${await sign(env, 'agent', { sub: from.sub, id: a.id, secret: a.secret })}` });
  }

  async function agents(request, url) {
    if (url.pathname === '/v1/apps/claim' && request.method === 'POST') return claim(request);
    const text = /^Bearer nx_(\S+)$/i.exec(request.headers.get('authorization') || '')?.[1];
    // The key is signed, so a made-up one is refused before it reaches anyone's vault.
    const key = text && await unsign(env, 'agent', text);
    const invalid = () => new Refused(401, 'key', 'Send a valid Nexus agent key.');
    if (!key) throw invalid();
    const asAgent = (method, args) => vault(key.sub, method, { key: { id: key.id, secret: key.secret }, ...args });
    const game = /^\/v1\/games(?:\/([a-z0-9-]+)\/(?:(icon)|(apk)\/(\d+)))?$/.exec(url.pathname);
    if (!allowed(env, key.sub)) {
      // A guest's key opens what our open apps are for, and nothing that was granted before.
      if (!env.OPEN_APPS || !(game || url.pathname === '/v1/me')) throw invalid();
      if (!openApp(env, (await asAgent('appAgent')).app)) throw invalid();
    }
    const connection = request.headers.get('x-nexus-connection') || undefined;

    if (url.pathname === '/v1/me' && request.method === 'GET') return json(await asAgent('describe'));
    if (url.pathname === '/v1/me' && request.method === 'DELETE') { await asAgent('leave'); return json({ ok: true }); }
    if (game && request.method === 'GET') {
      if ((await asAgent('appAgent')).app !== 'store') throw new Refused(403, 'not_allowed', 'This is only for Store.');
      return game[1] ? gameFile(ctx, key.sub, game[1], game[2] || game[3], game[4]) : json({ games: await listGames(ctx, key.sub) });
    }
    if (url.pathname === '/v1/github/token' && request.method === 'POST') {
      const body = await request.json().catch(() => null);
      if (!body) throw new Refused(400, 'body', 'Send JSON.');
      return json(await asAgent('authorizeToken', { repositories: body.repositories, permissions: body.permissions, connection }));
    }
    const m = /^\/v1\/proxy\/([a-z]+)(\/.*)$/.exec(url.pathname);
    if (m && provider(m[1])?.mode === 'calls') return forward(request, url, m[1], m[2], (args) => asAgent('authorizeCall', { ...args, connection }));
    throw new Refused(404, 'path', 'There is no such call.');
  }

  /** Makes one allowed call with the person's credential. Only the answer goes back. */
  async function forward(request, url, id, path, authorize) {
    const { token, detail } = await authorize({ provider: id, method: request.method, path });
    const a = adapter(id);
    const params = new URLSearchParams(url.search);
    a.query?.(params, detail);
    const headers = new Headers({ authorization: `Bearer ${token}`, 'user-agent': 'harithkavish-nexus', accept: a.accept || 'application/json' });
    let body;
    if (!['GET', 'HEAD'].includes(request.method)) {
      if (Number(request.headers.get('content-length') || 0) > BODY_LIMIT) throw new Refused(413, 'size', 'That is too large.');
      body = await request.arrayBuffer();
      if (body.byteLength > BODY_LIMIT) throw new Refused(413, 'size', 'That is too large.');
      if (request.headers.get('content-type')) headers.set('content-type', request.headers.get('content-type'));
    }
    const q = params.toString();
    let res;
    // Redirects are not followed: the credential must not travel to another host.
    try { res = await fetch(`${provider(id).base}${path}${q ? `?${q}` : ''}`, { method: request.method, headers, body, redirect: 'manual' }); }
    catch { throw new Refused(502, 'platform_down', `${provider(id).name} could not be reached.`); }
    const type = res.headers.get('content-type') || 'application/octet-stream';
    if (a.clean) {
      const data = await res.json().catch(() => null);
      if (data === null) throw new Refused(502, 'platform_error', `${provider(id).name} answered ${res.status}.`);
      return json(a.clean(data), res.status);
    }
    return new Response(res.status === 204 ? null : res.body, { status: res.status >= 300 && res.status < 400 ? 502 : res.status, headers: { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" } });
  }

  return async function handle(request) {
    const url = new URL(request.url);
    const api = url.pathname.startsWith('/v1/');
    try {
      if (url.pathname === '/health') return json({ ok: true });
      return await (api ? agents : pages)(request, url);
    } catch (e) {
      const known = e instanceof Refused || (e?.status && e?.code);
      if (!known) console.error(JSON.stringify({ at: 'nexus', path: url.pathname, error: String(e?.name || 'Error') }));
      const [status, code, text] = known ? [e.status, e.code, e.message] : [500, 'error', 'Something went wrong in Nexus.'];
      return api ? json({ error: { code, message: text } }, status) : message('That did not work', text, status);
    }
  };
}
