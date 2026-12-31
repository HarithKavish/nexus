// Cloudflare, through an OAuth client the owner registers once. The person picks which accounts
// it may reach on Cloudflare's own page. Refresh tokens change on every use, and reusing an old
// one ends the connection, which is why the vault allows one refresh at a time.

import { Refused } from '../refused.js';
import { ask, bearer, callback, form, withQuery } from './shared.js';

const OAUTH = 'https://dash.cloudflare.com/oauth2';
const API = 'https://api.cloudflare.com/client/v4';

async function tokens(ctx, fields) {
  const d = await ask(ctx.fetch, 'Cloudflare', `${OAUTH}/token`, form({ client_id: ctx.env.CLOUDFLARE_CLIENT_ID, client_secret: ctx.env.CLOUDFLARE_CLIENT_SECRET, ...fields }));
  if (!d.access_token) throw new Refused(409, 'reconnect', 'Cloudflare did not accept this connection. Connect it again.');
  return { access: d.access_token, refresh: d.refresh_token || fields.refresh_token || null, expires: d.expires_in ? ctx.now() + d.expires_in * 1000 : null };
}

export const cloudflare = {
  configured: (env) => !!(env.CLOUDFLARE_CLIENT_ID && env.CLOUDFLARE_CLIENT_SECRET && env.CLOUDFLARE_SCOPES),
  // Cloudflare grants nothing when the scope list is left out, so it is always sent.
  start: ({ env }, { state, challenge }) => withQuery(`${OAUTH}/auth`, { response_type: 'code', client_id: env.CLOUDFLARE_CLIENT_ID, redirect_uri: callback(env, 'cloudflare'), scope: env.CLOUDFLARE_SCOPES, state, code_challenge: challenge, code_challenge_method: 'S256' }),
  async exchange(ctx, { code, verifier }) {
    const secret = await tokens(ctx, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: callback(ctx.env, 'cloudflare') });
    const detail = await this.inspect(secret, {}, ctx);
    if (!detail.accounts.length) throw new Refused(400, 'empty', 'Cloudflare gave access to no account.');
    // Named by its exact set of accounts: reconnecting with one more is a new connection, so that
    // a permission on everything in the old one never grows to cover an account added later.
    return { externalId: detail.accounts.map((a) => a.id).sort().join(','), name: detail.accounts.map((a) => a.name).join(', '), secret, detail };
  },
  async inspect(secret, detail, { fetch }) {
    const d = await ask(fetch, 'Cloudflare', `${API}/accounts?per_page=50`, bearer(secret.access));
    return { ...detail, accounts: (d.result || []).map((a) => ({ id: a.id, name: a.name })) };
  },
  refresh(secret, ctx) {
    if (!secret.refresh) throw new Refused(409, 'reconnect', 'Cloudflare needs connecting again.');
    return tokens(ctx, { grant_type: 'refresh_token', refresh_token: secret.refresh });
  },
  revoke: (secret, { env, fetch }) => fetch(`${OAUTH}/revoke`, form({ client_id: env.CLOUDFLARE_CLIENT_ID, client_secret: env.CLOUDFLARE_CLIENT_SECRET, token: secret.refresh || secret.access }))
    .then((r) => { if (!r.ok) throw new Error('not revoked'); }),
};
