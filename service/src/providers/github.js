// The Nexus GitHub App. A person signs in to GitHub through it, and installs it on the accounts
// they own. Agents then get installation tokens limited to named repositories and permissions.

import { b64url } from '../crypto.js';
import { Refused } from '../refused.js';
import { ask, bearer, callback, form, withQuery } from './shared.js';

const API = 'https://api.github.com';
const TOKEN = 'https://github.com/login/oauth/access_token';

/** GitHub issues PKCS#1 keys; Web Crypto reads PKCS#8, which is the same key in a wrapper. */
export function pkcs8(pem) {
  const text = String(pem || '').replace(/\\n/g, '\n');
  const der = Uint8Array.from(atob(text.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
  if (!text.includes('BEGIN RSA PRIVATE KEY')) return der;
  const size = (n) => { if (n < 0x80) return [n]; const b = []; for (; n; n >>= 8) b.unshift(n & 0xff); return [0x80 | b.length, ...b]; };
  const body = [0x02, 0x01, 0x00, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00, 0x04, ...size(der.length), ...der];
  return Uint8Array.from([0x30, ...size(body.length), ...body]);
}

async function appToken({ env, now }) {
  const key = await crypto.subtle.importKey('pkcs8', pkcs8(env.GITHUB_APP_PRIVATE_KEY), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const part = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const t = Math.floor(now() / 1000);
  const text = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: t - 60, exp: t + 540, iss: String(env.GITHUB_APP_ID) })}`;
  return `${text}.${b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(text)))}`;
}

async function userToken(ctx, fields) {
  const d = await ask(ctx.fetch, 'GitHub', TOKEN, form({ client_id: ctx.env.GITHUB_CLIENT_ID, client_secret: ctx.env.GITHUB_CLIENT_SECRET, ...fields }));
  // GitHub reports a refused code as 200 with an `error`.
  if (!d.access_token) throw new Refused(409, 'reconnect', 'GitHub did not accept this connection. Connect it again.');
  return { access: d.access_token, refresh: d.refresh_token || null, expires: d.expires_in ? ctx.now() + d.expires_in * 1000 : null };
}

/**
 * The installations this person may lend to an agent.
 *
 * GitHub lists every installation a person can SEE, including an organisation they only read. An
 * installation token carries the app's full rights there, more than the person has, so only the
 * person's own account and organisations they administer count.
 */
async function installations(ctx, access, user) {
  const get = (path, options) => ask(ctx.fetch, 'GitHub', API + path, bearer(access), options);
  const found = [];
  for (let page = 1; page <= 10; page++) {
    const list = (await get(`/user/installations?per_page=100&page=${page}`)).installations || [];
    for (const i of list) {
      let own = i.account?.id === user.id;
      if (!own && i.target_type === 'Organization') {
        try {
          const m = await get(`/user/memberships/orgs/${encodeURIComponent(i.account.login)}`, { rejected: [401] });
          own = m.state === 'active' && m.role === 'admin';
        } catch (e) { if (e.code === 'reconnect') throw e; }
      }
      if (own && !i.suspended_at) found.push({ id: i.id, owner: i.account.login, repositories: i.repository_selection });
    }
    if (list.length < 100) break;
  }
  return found;
}

/** A token for one repository of the owner's own, minted by the app itself and used only inside Nexus. */
export async function ownToken(ctx, repository) {
  const as = { headers: { authorization: `Bearer ${await appToken(ctx)}` } };
  const { id } = await ask(ctx.fetch, 'GitHub', `${API}/repos/${repository}/installation`, as, { rejected: [] });
  const d = await ask(ctx.fetch, 'GitHub', `${API}/app/installations/${id}/access_tokens`, {
    method: 'POST', headers: { ...as.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ repositories: [repository.split('/')[1]], permissions: { contents: 'read' } }),
  }, { rejected: [] });
  return { token: d.token, expires: Date.parse(d.expires_at) };
}

export const github = {
  configured: (env) => !!(env.GITHUB_APP_ID && env.GITHUB_APP_SLUG && env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET && env.GITHUB_APP_PRIVATE_KEY),
  start: ({ env }, { state, challenge }) => withQuery('https://github.com/login/oauth/authorize', { client_id: env.GITHUB_CLIENT_ID, redirect_uri: callback(env, 'github'), state, code_challenge: challenge, code_challenge_method: 'S256' }),
  installUrl: (env) => `https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new`,

  async exchange(ctx, { code, verifier }) {
    const secret = await userToken(ctx, { code, code_verifier: verifier, redirect_uri: callback(ctx.env, 'github') });
    const user = await ask(ctx.fetch, 'GitHub', `${API}/user`, bearer(secret.access));
    const detail = { user: { id: user.id, login: user.login } };
    return { externalId: String(user.id), name: user.login, secret, detail: await this.inspect(secret, detail, ctx) };
  },
  inspect: async (secret, detail, ctx) => ({ ...detail, checked: ctx.now(), installations: await installations(ctx, secret.access, detail.user) }),
  refresh(secret, ctx) {
    if (!secret.refresh) throw new Refused(409, 'reconnect', 'GitHub needs connecting again.');
    return userToken(ctx, { grant_type: 'refresh_token', refresh_token: secret.refresh });
  },
  revoke: (secret, { env, fetch }) => ask(fetch, 'GitHub', `${API}/applications/${env.GITHUB_CLIENT_ID}/grant`, {
    method: 'DELETE', headers: { authorization: `Basic ${btoa(`${env.GITHUB_CLIENT_ID}:${env.GITHUB_CLIENT_SECRET}`)}`, 'content-type': 'application/json' }, body: JSON.stringify({ access_token: secret.access }),
  }),

  async token({ detail, owner, repos, permissions }, ctx) {
    const i = (detail.installations || []).find((x) => x.owner.toLowerCase() === owner);
    if (!i) throw new Refused(409, 'not_installed', `The Nexus app is not installed on ${owner}, or you do not administer it.`);
    const d = await ask(ctx.fetch, 'GitHub', `${API}/app/installations/${i.id}/access_tokens`, {
      method: 'POST', headers: { authorization: `Bearer ${await appToken(ctx)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ repositories: repos.map((r) => r.split('/')[1]), permissions }),
    }, { rejected: [] });
    return { token: d.token, expires_at: d.expires_at, permissions: d.permissions };
  },
};
