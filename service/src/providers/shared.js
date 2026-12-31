import { Refused } from '../refused.js';

/** A call to a platform. Its error text is never passed on: it can repeat what was sent. */
export async function ask(fetch, name, url, init = {}, { rejected = [400, 401, 403] } = {}) {
  let res;
  try { res = await fetch(url, { redirect: 'manual', ...init, headers: { 'user-agent': 'harithkavish-nexus', accept: 'application/json', ...init.headers } }); }
  catch { throw new Refused(502, 'platform_down', `${name} could not be reached.`); }
  if (rejected.includes(res.status)) throw new Refused(409, 'reconnect', `${name} did not accept this connection (${res.status}). Connect it again.`);
  if (!res.ok) throw new Refused(502, 'platform_error', `${name} answered ${res.status}.`);
  if (res.status === 204) return {};
  try { return await res.json(); } catch { throw new Refused(502, 'platform_error', `${name} sent an answer Nexus could not read.`); }
}

export const form = (fields) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
export const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });
export const basic = (id, secret) => `Basic ${btoa(`${id}:${secret}`)}`;
export const callback = (env, provider) => `${env.ORIGIN}/connect/${provider}/callback`;
export const withQuery = (url, params) => { const u = new URL(url); for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v); return u.toString(); };
