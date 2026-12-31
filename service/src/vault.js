// One person's vault: their connections, agents, grants, sessions and history.
//
// Every person has their own, in their own SQLite database (one Durable Object per account
// subject). There is no table that holds two people, so no missing WHERE clause can show one
// person's data to another. Each vault also remembers whose it is and refuses anyone else.
//
// This file is plain JavaScript over `sql.exec`, so the tests run it on a real database.

import { APPS, cleanDevice } from './apps.js';
import { CATALOGUE, allowsCall, allowsPermission, capability, provider } from './catalogue.js';
import { open, random, same, seal, sha256 } from './crypto.js';
import { adapter } from './providers/index.js';
import { Refused } from './refused.js';

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL)',
  `CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY, provider TEXT NOT NULL, external_id TEXT NOT NULL,
     name TEXT NOT NULL, detail TEXT NOT NULL, secret TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL,
     updated INTEGER NOT NULL, UNIQUE (provider, external_id))`,
  `CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, hash TEXT NOT NULL,
     status TEXT NOT NULL, created INTEGER NOT NULL, last_used INTEGER)`,
  `CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY, agent TEXT NOT NULL, connection TEXT NOT NULL,
     capability TEXT NOT NULL, resources TEXT NOT NULL, expires INTEGER, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL,
     action TEXT NOT NULL, target TEXT NOT NULL, outcome TEXT NOT NULL)`,
];
const AUDIT_ROWS = 5000;
export const SESSION_MS = 12 * 3600_000;
const DAY = 86_400_000;
const CLAIM_MS = 5 * 60_000;

/** What the outside may call. Everything else on the class is private. */
export const METHODS = new Set(['signIn', 'checkSession', 'signOut', 'overview', 'connect', 'refreshConnection', 'disconnect',
  'addAgent', 'setAgent', 'removeAgent', 'grant', 'revoke', 'pause', 'describe', 'appAgent', 'authorizeToken', 'authorizeCall', 'allowApp', 'claimApp', 'leave', 'erase']);

export class Vault {
  constructor({ sql, env, fetch, now = Date.now }) {
    Object.assign(this, { sql, env, fetch, now });
    this.refreshing = new Map();   // connection -> the one refresh in progress
  }

  rows(query, ...args) { return [...this.sql.exec(query, ...args)]; }
  row(query, ...args) { return this.rows(query, ...args)[0] || null; }

  exists() { return !!this.row("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'"); }
  meta(k) { return this.row('SELECT v FROM meta WHERE k = ?', k)?.v ?? null; }
  setMeta(k, v) { this.sql.exec('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', k, String(v)); }

  /** Only `signIn` may create a vault, so guessing at IDs leaves nothing behind. */
  mine(sub) {
    if (!this.exists() || this.meta('owner') !== sub) throw new Refused(401, 'unknown', 'Sign in first.');
  }

  log(actor, action, target, outcome) {
    this.sql.exec('INSERT INTO audit (at, actor, action, target, outcome) VALUES (?, ?, ?, ?, ?)', this.now(), actor, action, String(target).slice(0, 300), outcome);
    this.sql.exec('DELETE FROM audit WHERE id <= (SELECT MAX(id) FROM audit) - ?', AUDIT_ROWS);
  }

  // --- the person ---------------------------------------------------------------------------

  async signIn(sub, { name, picture }) {
    const token = random();
    const hash = await sha256(token);
    if (!this.exists()) for (const s of SCHEMA) this.sql.exec(s);
    if (this.meta('owner') === null) this.setMeta('owner', sub);
    this.mine(sub);
    this.setMeta('name', name || '');
    this.setMeta('picture', /^https:\/\/[^\s"<>]{1,1000}$/.test(picture || '') ? picture : '');
    this.sql.exec('DELETE FROM sessions WHERE expires <= ?', this.now());
    this.sql.exec('INSERT INTO sessions (hash, expires) VALUES (?, ?)', hash, this.now() + SESSION_MS);
    this.log('you', 'sign in', 'Nexus', 'ok');
    return { token };
  }

  async checkSession(sub, { token }) {
    const hash = await sha256(token);
    this.mine(sub);
    return !!this.row('SELECT hash FROM sessions WHERE hash = ? AND expires > ?', hash, this.now());
  }

  async signOut(sub, { token }) {
    const hash = await sha256(token);
    this.mine(sub);
    this.sql.exec('DELETE FROM sessions WHERE hash = ?', hash);
  }

  overview(sub) {
    this.mine(sub);
    return {
      name: this.meta('name'),
      picture: this.meta('picture'),   // null: they last signed in before Nexus kept one
      paused: this.meta('paused') === 'yes',
      connections: this.rows('SELECT id, provider, name, detail, status, created FROM connections ORDER BY provider, name').map((c) => ({ ...c, detail: JSON.parse(c.detail) })),
      agents: this.rows('SELECT id, name, status, created, last_used FROM agents ORDER BY name').map((a) => ({ ...a, app: this.appOf(a.id) })),
      grants: this.rows('SELECT * FROM grants ORDER BY created').map(readGrant),
      audit: this.rows('SELECT at, actor, action, target, outcome FROM audit ORDER BY id DESC LIMIT 100'),
    };
  }

  /** Removes everything about this person. The caller then deletes the storage itself. */
  async erase(sub) {
    this.mine(sub);
    for (const c of this.rows('SELECT id FROM connections')) await this.disconnect(sub, { id: c.id });
    for (const t of ['sessions', 'grants', 'agents', 'connections', 'audit', 'meta']) this.sql.exec(`DELETE FROM ${t}`);
  }

  // --- connections --------------------------------------------------------------------------

  /** `found` comes from a provider adapter that has just proved the credential works. */
  async connect(sub, { provider: p, found }) {
    this.mine(sub);
    if (!provider(p)) throw new Refused(400, 'provider', 'Unknown platform.');
    const old = this.row('SELECT id FROM connections WHERE provider = ? AND external_id = ?', p, found.externalId);
    const id = old?.id || random(9);
    const secret = await seal(this.env, sub, id, found.secret);
    this.sql.exec(`INSERT INTO connections (id, provider, external_id, name, detail, secret, status, created, updated)
      VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?) ON CONFLICT (provider, external_id) DO UPDATE SET
      name = excluded.name, detail = excluded.detail, secret = excluded.secret, status = 'active', updated = excluded.updated`,
    id, p, found.externalId, found.name, JSON.stringify(found.detail || {}), secret, this.now(), this.now());
    this.log('you', old ? 'reconnect' : 'connect', `${provider(p).name}: ${found.name}`, 'ok');
    return { id };
  }

  connection(id) {
    const c = this.row('SELECT * FROM connections WHERE id = ?', id);
    if (!c) throw new Refused(404, 'connection', 'No such connection.');
    return { ...c, detail: JSON.parse(c.detail) };
  }

  /** The stored secret, refreshed first when it is about to expire. One refresh at a time. */
  async secret(sub, c) {
    const current = await open(this.env, sub, c.id, this.connection(c.id).secret);
    const a = adapter(c.provider);
    if (!a.refresh || !current.expires || current.expires > this.now() + 60_000) return current;
    if (!this.refreshing.has(c.id)) {
      this.refreshing.set(c.id, (async () => {
        try {
          // Read again: a refresh that finished while we waited has already replaced it.
          const latest = await open(this.env, sub, c.id, this.connection(c.id).secret);
          if (latest.expires > this.now() + 60_000) return latest;
          const next = await a.refresh(latest, this);
          this.sql.exec('UPDATE connections SET secret = ?, updated = ? WHERE id = ?', await seal(this.env, sub, c.id, next), this.now(), c.id);
          return next;
        } catch (e) {
          // Only a definite "no" from the platform ends a connection. An outage does not.
          if (e instanceof Refused && e.code === 'reconnect') {
            this.sql.exec("UPDATE connections SET status = 'reconnect' WHERE id = ?", c.id);
            this.log('nexus', 'refresh', `${provider(c.provider).name}: ${c.name}`, 'needs reconnecting');
          }
          throw e;
        } finally { this.refreshing.delete(c.id); }
      })());
    }
    return this.refreshing.get(c.id);
  }

  /** Reads again what the connection reaches (GitHub: where the app is installed). */
  async refreshConnection(sub, { id }) {
    this.mine(sub);
    const c = this.connection(id);
    const a = adapter(c.provider);
    if (!a.inspect) return;
    const detail = await a.inspect(await this.secret(sub, c), c.detail, this);
    this.sql.exec('UPDATE connections SET detail = ?, updated = ? WHERE id = ?', JSON.stringify(detail), this.now(), id);
  }

  async disconnect(sub, { id }) {
    this.mine(sub);
    const c = this.connection(id);
    let outcome = 'ok';
    try { await adapter(c.provider).revoke?.(await this.secret(sub, c), this); } catch { outcome = 'removed here; the platform did not confirm'; }
    this.sql.exec('DELETE FROM grants WHERE connection = ?', id);
    this.sql.exec('DELETE FROM connections WHERE id = ?', id);
    this.log('you', 'disconnect', `${provider(c.provider).name}: ${c.name}`, outcome);
  }

  // --- agents and grants --------------------------------------------------------------------

  async addAgent(sub, { name }) {
    const secret = random();
    const hash = await sha256(secret);
    this.mine(sub);
    const n = String(name || '').trim();
    if (!/^[\w .-]{1,60}$/.test(n)) throw new Refused(400, 'name', 'Give the agent a short name: letters, numbers, spaces, dots and dashes.');
    if (this.row('SELECT id FROM agents WHERE name = ?', n)) throw new Refused(409, 'name', 'An agent with that name already exists.');
    const id = random(9);
    this.sql.exec("INSERT INTO agents (id, name, hash, status, created) VALUES (?, ?, ?, 'active', ?)", id, n, hash, this.now());
    this.log('you', 'add agent', n, 'ok');
    return { id, secret };
  }

  /** Which of our phone apps an agent is, or null for any other agent. */
  appOf(id) { return this.meta(`app:${id}`); }

  dropAgent(id) {
    this.sql.exec('DELETE FROM grants WHERE agent = ?', id);
    this.sql.exec('DELETE FROM agents WHERE id = ?', id);
    this.sql.exec('DELETE FROM meta WHERE k = ?', `app:${id}`);
  }

  agentRow(id) {
    const a = this.row('SELECT * FROM agents WHERE id = ?', id);
    if (!a) throw new Refused(404, 'agent', 'No such agent.');
    return a;
  }

  setAgent(sub, { id, status }) {
    this.mine(sub);
    if (!['active', 'stopped'].includes(status)) throw new Refused(400, 'status', 'Unknown status.');
    const a = this.agentRow(id);
    this.sql.exec('UPDATE agents SET status = ? WHERE id = ?', status, id);
    this.log('you', status === 'active' ? 'start agent' : 'stop agent', a.name, 'ok');
  }

  removeAgent(sub, { id }) {
    this.mine(sub);
    const a = this.agentRow(id);
    this.dropAgent(id);
    this.log('you', 'remove agent', a.name, 'ok');
  }

  grant(sub, { agent, connection, capability: cap, resources, days }) {
    this.mine(sub);
    const a = this.agentRow(agent);
    const c = this.connection(connection);
    const known = capability(c.provider, cap);
    if (!known) throw new Refused(400, 'capability', `${provider(c.provider).name} has no such permission.`);
    const list = [...new Set((resources || []).map((r) => String(r).trim()).filter(Boolean))];
    if (!list.length) throw new Refused(400, 'resources', 'Say what it covers, or * for everything.');
    const shape = c.provider === 'github' ? /^(?:\*|[A-Za-z0-9-]+\/(?:\*|[A-Za-z0-9._-]+))$/ : /^(?:\*|[A-Za-z0-9._-]+)$/;
    const bad = list.find((r) => !shape.test(r));
    if (bad) throw new Refused(400, 'resources', `"${bad.slice(0, 80)}" is not one of: ${provider(c.provider).resource}, or *.`);
    const n = days === undefined || days === null || days === '' ? null : Number(days);
    if (n !== null && !(n > 0 && n <= 3650)) throw new Refused(400, 'days', 'Days must be a number above 0.');
    const id = random(9);
    this.sql.exec('INSERT INTO grants (id, agent, connection, capability, resources, expires, created) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, agent, connection, cap, JSON.stringify(list), n === null ? null : this.now() + n * DAY, this.now());
    this.log('you', 'allow', `${a.name}: ${known.label} on ${list.join(', ')}`, 'ok');
    return { id };
  }

  revoke(sub, { id }) {
    this.mine(sub);
    const g = this.row('SELECT * FROM grants WHERE id = ?', id);
    if (!g) throw new Refused(404, 'grant', 'No such permission.');
    this.sql.exec('DELETE FROM grants WHERE id = ?', id);
    this.log('you', 'take back', `${this.agentRow(g.agent).name}: ${g.capability}`, 'ok');
  }

  pause(sub, { paused }) {
    this.mine(sub);
    this.setMeta('paused', paused ? 'yes' : 'no');
    this.log('you', paused ? 'pause all agents' : 'resume agents', 'Nexus', 'ok');
  }

  // --- phone apps ---------------------------------------------------------------------------
  // The person approves on a page; the app then trades the one-time code, and the secret it made
  // before asking, for its own agent key. The key itself never passes through the browser.

  async allowApp(sub, { app, challenge, device }) {
    const code = random();
    const hash = await sha256(code);
    this.mine(sub);
    if (!Object.hasOwn(APPS, app)) throw new Refused(400, 'app', 'Nexus does not know that app.');
    // One at a time: a newer approval replaces one that was never used.
    this.setMeta('approval', JSON.stringify({ hash, app, challenge, device: cleanDevice(device), expires: this.now() + CLAIM_MS }));
    this.log('you', 'approve app', APPS[app].name, 'ok');
    return { code };
  }

  async claimApp(sub, { code, verifier }) {
    const [hash, challenge] = await Promise.all([sha256(code), sha256(verifier)]);
    this.mine(sub);
    const a = JSON.parse(this.meta('approval') || 'null');
    const refuse = () => { throw new Refused(400, 'code', 'This approval has expired or was already used. Start again in the app.'); };
    if (!a || !same(a.hash, hash)) refuse();
    // Used up by the first attempt, right or wrong.
    this.sql.exec("DELETE FROM meta WHERE k = 'approval'");
    if (a.expires <= this.now() || !same(a.challenge, challenge)) refuse();
    const { name } = APPS[a.app];
    const wanted = a.device ? `${name} on ${a.device}` : name;
    const taken = new Set(this.rows('SELECT name FROM agents').map((r) => r.name));
    let free = wanted;
    for (let n = 2; taken.has(free); n++) free = `${wanted} ${n}`;
    const agent = await this.addAgent(sub, { name: free });
    this.setMeta(`app:${agent.id}`, a.app);
    return agent;
  }

  /** An agent gives up its own access, as when someone disconnects inside the app. */
  async leave(sub, { key }) {
    const a = await this.agent(sub, key);
    this.dropAgent(a.id);
    this.log(a.name, 'leave', 'Nexus', 'ok');
  }

  // --- what an agent asks -------------------------------------------------------------------

  async agent(sub, { id, secret }) {
    const hash = await sha256(secret);
    this.mine(sub);
    const a = this.row('SELECT * FROM agents WHERE id = ?', id);
    if (!a || !same(a.hash, hash)) throw new Refused(401, 'key', 'This agent key is not valid.');
    if (a.status !== 'active') throw new Refused(403, 'stopped', 'This agent is stopped.');
    if (this.meta('paused') === 'yes') throw new Refused(403, 'paused', 'All agents are paused.');
    this.sql.exec('UPDATE agents SET last_used = ? WHERE id = ?', this.now(), a.id);
    return a;
  }

  /** The agent's live grants on one platform, each with its connection. */
  grantsOf(agent, providerId) {
    return this.rows(`SELECT g.* FROM grants g JOIN connections c ON c.id = g.connection
      WHERE g.agent = ? AND c.provider = ? AND c.status = 'active' AND (g.expires IS NULL OR g.expires > ?)`, agent, providerId, this.now()).map(readGrant);
  }

  deny(a, action, target, message) {
    this.log(a.name, action, target, 'refused');
    throw new Refused(403, 'not_allowed', message);
  }

  /** The one connection to use. Never a guess between two. */
  choose(a, action, target, ids, wanted) {
    const left = [...new Set(ids)].filter((id) => !wanted || id === wanted);
    if (!left.length) this.deny(a, action, target, 'This agent has no permission for that.');
    if (left.length > 1) throw new Refused(409, 'which_connection', `More than one connection allows this. Send x-nexus-connection with one of: ${left.join(', ')}.`);
    return this.connection(left[0]);
  }

  /** Refuses any agent that is not one of our phone apps. */
  async appAgent(sub, { key }) {
    const a = await this.agent(sub, key);
    const app = this.appOf(a.id);
    if (!app) throw new Refused(403, 'not_allowed', 'This is only for our own apps.');
    return { app };
  }

  async describe(sub, { key }) {
    const a = await this.agent(sub, key);
    return {
      agent: a.name,
      // Our own apps say on the approval page that they show these.
      ...(this.appOf(a.id) && { person: { name: this.meta('name'), picture: this.meta('picture') || null } }),
      grants: Object.keys(CATALOGUE).flatMap((p) => this.grantsOf(a.id, p).map((g) => ({ provider: p, connection: g.connection, capability: g.capability, resources: g.resources, expires: g.expires }))),
    };
  }

  /** A GitHub token limited to exactly the repositories and permissions asked for and allowed. */
  async authorizeToken(sub, { key, repositories, permissions, connection }) {
    const a = await this.agent(sub, key);
    const repos = Array.isArray(repositories) ? [...new Set(repositories.map(String))] : [];
    const wanted = Object.entries(permissions || {});
    if (!repos.length || repos.length > 50 || repos.some((r) => !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(r))) throw new Refused(400, 'repositories', 'Send repositories as a list of owner/name.');
    if (!wanted.length || wanted.some(([, l]) => l !== 'read' && l !== 'write')) throw new Refused(400, 'permissions', 'Send permissions such as {"contents":"read"}.');
    const owner = repos[0].split('/')[0].toLowerCase();
    if (repos.some((r) => r.split('/')[0].toLowerCase() !== owner)) throw new Refused(400, 'repositories', 'One token covers repositories of one owner.');

    const target = `${wanted.map(([p, l]) => `${p}:${l}`).join(' ')} on ${repos.join(', ')}`;
    const able = () => {
      const grants = this.grantsOf(a.id, 'github');
      return [...new Set(grants.map((g) => g.connection))].filter((id) => wanted.every(([p, l]) => repos.every((r) => grants.some((g) => g.connection === id && allowsPermission(g, p, l, r)))));
    };
    let c = this.choose(a, 'GitHub token', target, able(), connection);
    // Someone who stops administering an organisation stops being able to lend it.
    if (this.now() - c.detail.checked > DAY) { await this.refreshConnection(sub, { id: c.id }); c = this.connection(c.id); }
    const token = await adapter('github').token({ secret: await this.secret(sub, c), detail: c.detail, owner, repos, permissions: Object.fromEntries(wanted) }, this);
    // The person may have taken the permission back while GitHub was answering.
    const still = this.row("SELECT id FROM agents WHERE id = ? AND status = 'active'", a.id) && this.meta('paused') !== 'yes' && able().includes(c.id);
    if (!still) this.deny(a, 'GitHub token', target, 'This permission was taken back.');
    this.log(a.name, 'GitHub token', target, 'ok');
    return token;
  }

  /** Permission and credential for one call. The credential goes to Nexus's own Worker, never the agent. */
  async authorizeCall(sub, { key, provider: p, method, path, connection }) {
    const a = await this.agent(sub, key);
    if (provider(p)?.mode !== 'calls') throw new Refused(404, 'provider', 'Nexus makes no calls to that platform.');
    const target = `${method} ${path}`;
    const ids = this.grantsOf(a.id, p).filter((g) => allowsCall(g, p, method, path)).map((g) => g.connection);
    const c = this.choose(a, provider(p).name, target, ids, connection);
    const secret = await this.secret(sub, c);
    this.log(a.name, provider(p).name, target, 'ok');
    return { token: secret.access, detail: c.detail };
  }
}

const readGrant = (g) => ({ ...g, resources: JSON.parse(g.resources) });
