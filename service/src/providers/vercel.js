// Vercel, through an integration. What is stored is the installation; Nexus asks for a token
// that lasts an hour whenever a call needs one.

import { Refused } from '../refused.js';
import { ask, basic, bearer, callback, form, withQuery } from './shared.js';

const TOKEN = 'https://api.vercel.com/v2/oauth/access_token';

async function shortToken(installation, ctx) {
  const init = form({ grant_type: 'client_credentials', installation_id: installation });
  init.headers.authorization = basic(ctx.env.VERCEL_CLIENT_ID, ctx.env.VERCEL_CLIENT_SECRET);
  const d = await ask(ctx.fetch, 'Vercel', TOKEN, init);
  return { installation, access: d.access_token, expires: ctx.now() + (d.expires_in || 3600) * 1000 };
}

/** Vercel returns environment variables, values included, inside projects as well. */
function withoutValues(x) {
  if (Array.isArray(x)) return x.map(withoutValues);
  if (!x || typeof x !== 'object') return x;
  return Object.fromEntries(Object.entries(x).filter(([k]) => !('key' in x && (k === 'value' || k === 'decrypted'))).map(([k, v]) => [k, withoutValues(v)]));
}

export const vercel = {
  configured: (env) => !!(env.VERCEL_CLIENT_ID && env.VERCEL_CLIENT_SECRET && env.VERCEL_INTEGRATION_SLUG),
  start: ({ env }, { state }) => withQuery(`https://vercel.com/integrations/${env.VERCEL_INTEGRATION_SLUG}/new`, { state }),
  async exchange(ctx, { code }) {
    const d = await ask(ctx.fetch, 'Vercel', TOKEN, form({ client_id: ctx.env.VERCEL_CLIENT_ID, client_secret: ctx.env.VERCEL_CLIENT_SECRET, code, redirect_uri: callback(ctx.env, 'vercel') }));
    if (!d.installation_id) throw new Refused(409, 'reconnect', 'Vercel did not name an installation. Connect it again.');
    const secret = await shortToken(d.installation_id, ctx);
    let name = 'personal account';
    if (d.team_id) {
      name = d.team_id;
      try { name = (await ask(ctx.fetch, 'Vercel', `https://api.vercel.com/v2/teams/${encodeURIComponent(d.team_id)}`, bearer(secret.access))).slug || name; } catch { /* the ID will do */ }
    }
    return { externalId: d.team_id || d.user_id || d.installation_id, name, secret, detail: { team: d.team_id || null } };
  },
  refresh: (secret, ctx) => shortToken(secret.installation, ctx),
  revoke: (secret, ctx) => shortToken(secret.installation, ctx).then((s) => ask(ctx.fetch, 'Vercel', `https://api.vercel.com/v1/integrations/configuration/${encodeURIComponent(secret.installation)}`, { method: 'DELETE', ...bearer(s.access) })),

  /** Calls stay inside the connected team, and never ask for decrypted values. */
  query(params, detail) {
    if (params.has('decrypt') && params.get('decrypt') !== 'false') throw new Refused(403, 'not_allowed', 'Nexus never reads environment variable values.');
    for (const k of ['teamId', 'slug']) params.delete(k);
    if (detail.team) params.set('teamId', detail.team);
  },
  clean: withoutValues,
};
