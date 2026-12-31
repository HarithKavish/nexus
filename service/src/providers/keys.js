// Platforms with nothing to install: the person pastes a credential made for Nexus.
//   Neon    offers apps only to its partners, so this is an API key.
//   Atlas   offers apps only to approved partners, so this is a service account.

import { Refused } from '../refused.js';
import { ask, basic, bearer, form } from './shared.js';

const need = (fields, name, shape) => {
  const v = String(fields[name] || '').trim();
  if (!shape.test(v)) throw new Refused(400, 'credential', 'That does not look like the credential asked for.');
  return v;
};

export const neon = {
  configured: () => true,
  fields: [{ name: 'key', label: 'API key', hint: 'Neon console, Organization settings, API keys. A key limited to one project is safest.' }],
  async fromForm(ctx, fields) {
    const key = need(fields, 'key', /^[A-Za-z0-9_-]{20,200}$/);
    const id = String(fields.project || '').trim();
    // A key limited to one project cannot list projects, so the person may name it.
    if (id && !/^[a-z0-9-]{3,80}$/.test(id)) throw new Refused(400, 'credential', 'That does not look like a Neon project ID.');
    const d = await ask(ctx.fetch, 'Neon', `https://console.neon.tech/api/v2/projects${id ? `/${id}` : '?limit=100'}`, bearer(key));
    const projects = (id ? [d.project] : d.projects || []).filter(Boolean).map((p) => ({ id: p.id, name: p.name }));
    if (!projects.length) throw new Refused(400, 'empty', 'This key reaches no project.');
    return { externalId: projects.map((p) => p.id).sort().join(','), name: projects.map((p) => p.name).join(', ').slice(0, 120), secret: { access: key }, detail: { projects } };
  },
};
neon.fields.push({ name: 'project', label: 'Project ID, if the key is limited to one', optional: true });

async function atlasToken({ client, clientSecret }, ctx) {
  const init = form({ grant_type: 'client_credentials' });
  init.headers.authorization = basic(client, clientSecret);
  const d = await ask(ctx.fetch, 'MongoDB Atlas', 'https://cloud.mongodb.com/api/oauth/token', init);
  return { client, clientSecret, access: d.access_token, expires: ctx.now() + (d.expires_in || 3600) * 1000 };
}

export const ATLAS_ACCEPT = 'application/vnd.atlas.2025-03-12+json';

export const atlas = {
  configured: () => true,
  fields: [
    { name: 'client', label: 'Service account client ID', hint: 'Atlas, Organization, Applications, Service Accounts. "Organization Read Only" is enough.' },
    { name: 'secret', label: 'Client secret' },
  ],
  async fromForm(ctx, fields) {
    const secret = await atlasToken({ client: need(fields, 'client', /^mdb_sa_id_[A-Za-z0-9]+$/), clientSecret: need(fields, 'secret', /^mdb_sa_sk_[A-Za-z0-9_-]+$/) }, ctx);
    const d = await ask(ctx.fetch, 'MongoDB Atlas', 'https://cloud.mongodb.com/api/atlas/v2/groups?itemsPerPage=100', { headers: { ...bearer(secret.access).headers, accept: ATLAS_ACCEPT } });
    const projects = (d.results || []).map((p) => ({ id: p.id, name: p.name }));
    return { externalId: secret.client, name: projects.map((p) => p.name).join(', ').slice(0, 120) || 'no projects', secret, detail: { projects } };
  },
  refresh: (secret, ctx) => atlasToken(secret, ctx),
  accept: ATLAS_ACCEPT,
};
