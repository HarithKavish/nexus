// One-time setup, run by the owner on their own computer: npm run setup <step>
//
//   keys     makes the encryption key, once. Refuses if one exists, since replacing it would
//            make every stored connection unreadable.
//   account  makes the secret Nexus and the Account share, and sets it on both sides.
//   github   creates the GitHub App: opens a page, you press one button on GitHub.
//
// Secrets go straight from here into Cloudflare's and Vercel's stores. None is shown or saved.

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const CONFIG = fileURLToPath(new URL('wrangler.toml', import.meta.url));
const ORIGIN = 'https://connect.harithkavish.com';
const PORT = 8765;

export const MANIFEST = {
  name: 'HarithKavish Nexus',
  url: 'https://nexus.harithkavish.com',
  description: 'Connects your GitHub to Nexus, where you decide what each of your agents may do.',
  redirect_url: `http://localhost:${PORT}/created`,
  callback_urls: [`${ORIGIN}/connect/github/callback`],
  setup_url: `${ORIGIN}/connect/github/installed`,
  setup_on_update: true,
  request_oauth_on_install: false,
  // A private app installs only on the account that owns it, not on an organisation. Nexus
  // itself still lets in only the people listed in USERS.
  public: true,
  hook_attributes: { url: `${ORIGIN}/health`, active: false },
  default_events: [],
  // The most any agent could ever be given. Each agent gets only what its person allows.
  default_permissions: {
    metadata: 'read', contents: 'write', pull_requests: 'write', issues: 'write', actions: 'write',
    checks: 'read', statuses: 'write', workflows: 'write', administration: 'write', members: 'read',
  },
};

const attribute = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Puts values into the [vars] of a wrangler.toml, changing nothing else. */
export function withVars(toml, vars) {
  return Object.entries(vars).reduce((text, [k, v]) => {
    if (!/^[\w.-]+$/.test(String(v))) throw new Error(`Unexpected value for ${k}`);
    const line = new RegExp(`^${k} = ".*?"`, 'm');
    if (!line.test(text)) throw new Error(`${k} is not in wrangler.toml`);
    return text.replace(line, `${k} = "${v}"`);
  }, toml);
}

/** Creates the app. Resolves once GitHub's answer is stored. */
export function createGitHubApp({ fetch, save, port = PORT, ready = () => {} }) {
  const state = randomBytes(24).toString('base64url');
  return new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, `http://localhost:${port}`);
      const answer = (status, text) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Nexus setup</title><body style="font:1.1rem system-ui;max-width:40rem;margin:4rem auto;padding:0 1rem">${text}`); };
      if (url.pathname === '/') {
        return answer(200, `<h1>Create the Nexus app on GitHub</h1><p>GitHub will show its name and ask you to confirm.</p>
<form method="post" action="https://github.com/settings/apps/new?state=${state}"><input type="hidden" name="manifest" value="${attribute(JSON.stringify(MANIFEST))}"><button style="font:inherit;padding:.7rem 1.2rem">Continue to GitHub</button></form>`);
      }
      const code = url.searchParams.get('code') || '';
      if (url.pathname !== '/created' || url.searchParams.get('state') !== state || !/^[\w-]+$/.test(code)) return answer(400, '<p>That did not come from this setup. Nothing was changed.</p>');
      try {
        const r = await fetch(`https://api.github.com/app-manifests/${code}/conversions`, { method: 'POST', headers: { accept: 'application/vnd.github+json', 'user-agent': 'nexus-setup' } });
        if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
        const app = await r.json();
        save({
          vars: { GITHUB_APP_ID: app.id, GITHUB_APP_SLUG: app.slug, GITHUB_CLIENT_ID: app.client_id },
          secrets: { GITHUB_CLIENT_SECRET: app.client_secret, GITHUB_APP_PRIVATE_KEY: app.pem },
        });
        answer(200, '<h1>Done</h1><p>The app exists and its secrets are stored. You can close this page.</p>');
        resolve(app.slug);
      } catch (e) {
        answer(500, '<h1>That did not work</h1><p>Look at the terminal.</p>');
        reject(e);
      } finally { server.close(); server.closeAllConnections?.(); }
    });
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => ready(`http://localhost:${port}/`));
  });
}

// --- running it -------------------------------------------------------------------------------

// npx is started through Node itself, so no shell reads the command. Secrets travel on stdin.
export function npx(args, { input, cwd = HERE } = {}) {
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error('Start this with: npm run setup');
  const r = spawnSync(process.execPath, [join(dirname(npm), 'npx-cli.js'), '--yes', ...args], { cwd, input, encoding: 'utf8', stdio: 'pipe' });
  if (r.status !== 0) throw new Error(`"${args.slice(0, 3).join(' ')}" failed\n${r.stderr || r.error || ''}`);
  return r.stdout;
}
const wrangler = (args, options) => npx(['wrangler@4.176.2', ...args], options);

/** The names of the stored secrets. Before the first deployment there is no Worker, so there are
 *  none, and storing one makes an empty Worker. Any other failure stops: "unknown" is not "none". */
export function secretNames(run = wrangler) {
  try {
    const out = run(['secret', 'list', '--format', 'json']);
    return JSON.parse(out.slice(out.indexOf('['))).map((s) => s.name);
  } catch (e) {
    if (/Worker "nexus" not found/.test(e.message)) return [];
    throw e;
  }
}
const putSecrets = (secrets) => wrangler(['secret', 'bulk'], { input: JSON.stringify(secrets) });

const steps = {
  keys() {
    if (secretNames().includes('NEXUS_KEYS')) return console.log('Nexus already has its encryption key. Left as it is.');
    putSecrets({ NEXUS_KEYS: JSON.stringify({ 1: randomBytes(32).toString('base64') }) });
    console.log('Encryption key made and stored.');
  },
  account() {
    const folder = process.argv[3];
    if (!folder) throw new Error('Say where the account repository is: npm run setup account ../../account');
    const secret = randomBytes(32).toString('base64url');
    // The Account first: if that fails, Nexus keeps whatever it had.
    npx(['vercel', 'env', 'add', 'OAUTH_SECRET_NEXUS', 'production', '--sensitive', '--force'], { input: secret, cwd: folder });
    putSecrets({ ACCOUNT_CLIENT_SECRET: secret });
    console.log('Shared secret set on both sides. The Account reads it at its next deployment.');
  },
  async github() {
    // Prove the secrets can be stored before GitHub creates something they are needed for.
    if (secretNames().includes('GITHUB_APP_PRIVATE_KEY')) return console.log('Nexus already has a GitHub App. Left as it is.');
    const slug = await createGitHubApp({
      fetch, ready: (u) => console.log(`Open ${u} in the browser where you are signed in to GitHub.`),
      save({ vars, secrets }) { writeFileSync(CONFIG, withVars(readFileSync(CONFIG, 'utf8'), vars)); putSecrets(secrets); },
    });
    console.log(`Created ${slug}. wrangler.toml now names it: commit that, then deploy.`);
  },
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const step = steps[process.argv[2]];
  if (!step) { console.log('npm run setup keys | account <folder> | github'); process.exitCode = 1; } else {
    try { await step(); } catch (e) { console.error(e.message); process.exitCode = 1; }
  }
}
