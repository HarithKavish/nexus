import { DatabaseSync } from 'node:sqlite';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createApp } from '../src/app.js';
import { METHODS, Vault } from '../src/vault.js';
import { Refused } from '../src/refused.js';

export const ALICE = '11111111-1111-4111-8111-111111111111';
export const BOB = '22222222-2222-4222-8222-222222222222';
export const MALLORY = '33333333-3333-4333-8333-333333333333';
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });

export const testEnv = () => ({
  ORIGIN: 'https://connect.harithkavish.com', ACCOUNT_ORIGIN: 'https://account.harithkavish.com', ACCOUNT_CLIENT_SECRET: 'account-secret',
  USERS: `${ALICE}, ${BOB}`, NEXUS_KEYS: JSON.stringify({ 1: randomBytes(32).toString('base64') }),
  GITHUB_APP_ID: '1', GITHUB_APP_SLUG: 'nexus-test', GITHUB_CLIENT_ID: 'gh', GITHUB_CLIENT_SECRET: 'ghs', GITHUB_APP_PRIVATE_KEY: privateKey,
  CLOUDFLARE_CLIENT_ID: 'cf', CLOUDFLARE_CLIENT_SECRET: 'cfs', CLOUDFLARE_SCOPES: 'zone.read',
  VERCEL_CLIENT_ID: 'vc', VERCEL_CLIENT_SECRET: 'vcs', VERCEL_INTEGRATION_SLUG: 'nexus',
});

/** The same thing Durable Object storage offers, over a real SQLite database. */
function sqlOver(db) {
  return { exec(query, ...args) { const s = db.prepare(query); return s.columns().length ? s.all(...args).map((r) => ({ ...r })) : (s.run(...args), []); } };
}

/** All of Nexus in memory. `platform(url, init)` answers for the outside world. */
export function world(platform = () => new Response('{}', { status: 404 })) {
  const env = testEnv();
  const clock = { t: Date.UTC(2027, 0, 2) };
  const now = () => clock.t;
  const calls = [];
  const fetch = async (url, init = {}) => { calls.push({ url: String(url), init }); return platform(String(url), init, calls); };
  const vaults = new Map();
  const get = (sub) => {
    if (!vaults.has(sub)) { const db = new DatabaseSync(':memory:'); vaults.set(sub, { db, vault: new Vault({ sql: sqlOver(db), env, fetch, now }) }); }
    return vaults.get(sub);
  };
  const vault = async (sub, method, args = {}) => {
    if (!METHODS.has(method)) throw new Refused(400, 'method', 'No such call.');
    return structuredClone(await get(sub).vault[method](sub, structuredClone(args)));
  };
  const handle = createApp(env, { vault, fetch, now });
  const send = (path, { method = 'GET', cookie, form, body, headers = {}, origin = env.ORIGIN } = {}) => handle(new Request(env.ORIGIN + path, {
    method: form ? 'POST' : method, body: form ? new URLSearchParams(form) : body,
    headers: { ...(cookie && { cookie }), ...((form || method !== 'GET') && origin && { origin }), ...headers },
  }));
  return { env, clock, calls, vaults, get, vault, send };
}

export const cookies = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => !c.endsWith('=')).join('; ');
export const reply = (body, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
export const found = (over = {}) => ({ externalId: 'x1', name: 'x', secret: { access: 'PLATFORM-SECRET' }, detail: {}, ...over });
