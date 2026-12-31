// The pages. Server-rendered, no JavaScript at all, so there is nothing on them for an injected
// script to use. Every value is escaped by `html`; only `raw` is not.

import { APPS } from './apps.js';
import { CATALOGUE } from './catalogue.js';
import { adapter } from './providers/index.js';
import { STYLE } from './style.js';

class Raw { constructor(s) { this.s = s; } }
const escape = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const show = (v) => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(show).join('') : v === false || v === null || v === undefined ? '' : escape(v));
const html = (parts, ...values) => new Raw(parts.reduce((out, p, i) => out + p + (i < values.length ? show(values[i]) : ''), ''));

// Browsers apply form-action to every address a form is redirected through, so the platforms are
// listed, and so is auth: the Account sends people there when they are not signed in to it yet.
const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src https://nexus.harithkavish.com; base-uri 'none'; frame-ancestors 'none'; "
  + "form-action 'self' https://account.harithkavish.com https://auth.harithkavish.com https://github.com https://dash.cloudflare.com https://vercel.com";

function page(title, body, status = 200, cookies = []) {
  const doc = html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><title>${title}</title><link rel="icon" href="https://nexus.harithkavish.com/favicon.png"><style>${new Raw(STYLE)}</style></head>
<body><header><a class="brand" href="/"><img src="https://nexus.harithkavish.com/logo.png" alt="" width="32" height="32">Nexus</a><a href="https://nexus.harithkavish.com">All apps</a></header><main>${body}</main></body></html>`;
  const headers = new Headers({
    'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin', 'strict-transport-security': 'max-age=31536000', 'cross-origin-opener-policy': 'same-origin', 'x-robots-tag': 'noindex',
  });
  cookies.forEach((c) => headers.append('set-cookie', c));
  return new Response(doc.s, { status, headers });
}

const button = (action, fields, label, kind = 'quiet', about = '') => html`<form method="post" action="${action}">${Object.entries(fields).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}<button class="${kind}">${label}${about && html`<span class="sr"> ${about}</span>`}</button></form>`;
const when = (t) => (t ? html`<time datetime="${new Date(t).toISOString()}">${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC</time>` : 'never');

export const message = (title, text, status = 200, cookies = []) => page(title, html`<section class="card"><h1>${title}</h1><p>${text}</p><p><a href="/">Back to Nexus</a></p></section>`, status, cookies);

/** `ask` is the phone app that sent someone here. They come back to its question after signing in. */
export const signedOut = (ask) => (ask ? page(`Sign in to ${APPS[ask.app].name}`, html`<section class="card"><h1>Sign in to ${APPS[ask.app].name}</h1>
<p>Sign in, and you will see what ${APPS[ask.app].name} gets before anything is allowed.</p>
${button('/signin', { next: `/apps/connect?${new URLSearchParams(ask)}` }, 'Sign in with your HarithKavish Account', 'main')}</section>`) : page('Nexus', html`<section class="card"><h1>Your platforms and agents, in one place</h1>
<p>Connect GitHub, Cloudflare and others once. Then choose what each of your agents may do with them, and take it back whenever you like.</p>
${button('/signin', {}, 'Sign in with your HarithKavish Account', 'main')}</section>`));

/** What an app would get. The same list for everyone, and nothing beyond it. */
export function askApp(ask, name) {
  const a = APPS[ask.app];
  return page(`Sign in to ${a.name}`, html`<section class="card"><h1>Sign in to ${a.name}?</h1>
<p>You are signed in${name && html` as <strong>${name}</strong>`}. ${a.name}${ask.device && ` on ${ask.device}`} would be allowed to:</p>
<ul>${a.gets.map((g) => html`<li>${g}</li>`)}</ul>
<p class="muted">Continue only if you just asked for this in ${a.name}. You can take it back in Nexus whenever you like.</p>
<div class="actions">${button('/apps/allow', ask, `Continue to ${a.name}`, 'main')}${button('/signout', {}, 'Not you? Sign out')}</div></section>`);
}

/** For someone who may only use our apps: what they allowed, and the way out. */
export const guestHome = (data) => page('Nexus', html`<div class="row"><h1>Nexus</h1><div class="actions"><span>${data.name}</span>${button('/signout', {}, 'Sign out')}</div></div>
  <section class="card"><p>Nexus itself is not open yet. You can use it to sign in to our apps.</p></section>
  <section><h2>Where you are signed in</h2>${data.agents.length ? html`<ul class="card">${data.agents.map((a) => html`<li class="row"><div>${a.name}<p class="muted">Last used: ${when(a.last_used)}</p></div>${button('/agents/remove', { id: a.id }, 'Sign out', 'quiet', a.name)}</li>`)}</ul>` : html`<p>Nowhere.</p>`}</section>
  ${eraseForm}`);

const eraseForm = html`<section><details><summary>Delete everything Nexus holds about me</summary><form class="card stack" method="post" action="/erase"><p>This disconnects every platform and removes every agent, permission and record here. Your HarithKavish Account stays.</p>
  <label for="confirm">Type delete to confirm</label><input id="confirm" name="confirm" required autocomplete="off"><button class="danger">Delete everything</button></form></details></section>`;

export const appAllowed = (id, link) => page(`${APPS[id].name} is allowed`, html`<section class="card"><h1>Almost done</h1>
<p>Go back to ${APPS[id].name} within five minutes to finish.</p><p><a class="button main" href="${link}">Back to ${APPS[id].name}</a></p></section>`);

export const newKey = (name, key) => page('New agent key', html`<section class="card"><h1>Key for ${name}</h1>
<p>Copy it now. Nexus keeps only a fingerprint of it and cannot show it again.</p><pre tabindex="0">${key}</pre>
<p>Put it in the agent's own secret store. It can do nothing until you give it a permission.</p><p><a href="/">I have copied it</a></p></section>`);

function connection(c) {
  const p = CATALOGUE[c.provider];
  const reach = c.detail.installations?.map((i) => `${i.owner} (${i.repositories === 'all' ? 'all repositories' : 'chosen repositories'})`)
    || (c.detail.accounts || c.detail.projects)?.map((x) => `${x.name} (${x.id})`) || [];
  return html`<li class="row"><div><strong>${p.name}</strong> ${c.name}
  ${c.status === 'active' ? html`<span class="tag good">Connected</span>` : html`<span class="tag bad">Needs connecting again</span>`}
  ${reach.length > 0 && html`<p class="muted">Reaches ${reach.join(', ')}</p>`}
  ${c.provider === 'github' && !reach.length && html`<p>Nexus is not installed on any account you run yet. Use "Add accounts".</p>`}</div>
  <div class="actions">${c.provider === 'github' && html`<a class="button" href="${`https://github.com/apps/${c.app}/installations/new`}">Add accounts</a>`}
  ${adapter(c.provider).inspect && c.status === 'active' && button('/connections/refresh', { id: c.id }, 'Check again', 'quiet', `${p.name} ${c.name}`)}
  ${button('/connections/remove', { id: c.id }, 'Disconnect', 'danger', `${p.name} ${c.name}`)}</div></li>`;
}

function connectOptions(env) {
  return Object.entries(CATALOGUE).map(([id, p]) => {
    const a = adapter(id);
    if (!a.configured(env)) return html`<li class="row"><div><strong>${p.name}</strong><p class="muted">Not set up in Nexus yet.</p></div></li>`;
    if (!a.fields) return html`<li class="row"><strong>${p.name}</strong>${button(`/connect/${id}`, {}, `Connect ${p.name}`, 'main')}</li>`;
    return html`<li class="row"><details><summary>Connect ${p.name}</summary><form class="stack" method="post" action="/connect/${id}">
      ${a.fields.map((f) => html`<label for="${`${id}-${f.name}`}">${f.label}</label>${f.hint && html`<p class="muted" id="${`${id}-${f.name}-hint`}">${f.hint}</p>`}
      <input id="${`${id}-${f.name}`}" name="${f.name}" autocomplete="off" spellcheck="false" ${f.hint && html`aria-describedby="${`${id}-${f.name}-hint`}"`} ${!f.optional && html`required`} type="${f.optional || f.name === 'client' ? 'text' : 'password'}">`)}
      <button class="main">Connect ${p.name}</button></form></details></li>`;
  });
}

function agentCard(a, data) {
  const names = Object.fromEntries(data.connections.map((c) => [c.id, c]));
  const grants = data.grants.filter((g) => g.agent === a.id && names[g.connection]);
  return html`<li class="card"><div class="row"><div><h3>${a.name}</h3><p class="muted">${a.status === 'active' ? 'Running' : 'Stopped'}. Last used: ${when(a.last_used)}</p></div>
  <div class="actions">${a.status === 'active' ? button('/agents/set', { id: a.id, status: 'stopped' }, 'Stop', 'quiet', a.name) : button('/agents/set', { id: a.id, status: 'active' }, 'Start', 'quiet', a.name)}
  ${button('/agents/remove', { id: a.id }, 'Remove', 'danger', a.name)}</div></div>
  ${a.app ? html`<p>One of our own apps. It may:</p><ul>${APPS[a.app].gets.map((g) => html`<li>${g}</li>`)}</ul>` : ''}
  ${grants.length ? html`<ul>${grants.map((g) => {
    const c = names[g.connection];
    const cap = CATALOGUE[c.provider].capabilities[g.capability];
    return html`<li class="row"><div>${CATALOGUE[c.provider].name}: ${cap?.label || g.capability} ${cap?.strong && html`<span class="tag warn">Powerful</span>`}
      <p class="muted">On ${g.resources.map((r) => (r === '*' ? 'everything' : r)).join(', ')}. ${g.expires ? html`Until ${when(g.expires)}` : 'No end date'}</p></div>
      ${button('/grants/remove', { id: g.id }, 'Take back', 'quiet', `${cap?.label || g.capability} from ${a.name}`)}</li>`;
  })}</ul>` : !a.app && html`<p>It has no permissions, so it can do nothing.</p>`}
  ${!a.app && data.connections.length > 0 && html`<details><summary>Give ${a.name} a permission</summary><form class="stack" method="post" action="/grants/add"><input type="hidden" name="agent" value="${a.id}">
    <label for="${`p-${a.id}`}">Permission</label><select id="${`p-${a.id}`}" name="permission" required><option value="">Choose one</option>
    ${data.connections.filter((c) => c.status === 'active').map((c) => html`<optgroup label="${`${CATALOGUE[c.provider].name}: ${c.name}`}">${Object.entries(CATALOGUE[c.provider].capabilities).map(([id, cap]) => html`<option value="${`${c.id}|${id}`}">${cap.label}${cap.strong && ' (powerful)'}</option>`)}</optgroup>`)}</select>
    <label for="${`r-${a.id}`}">What it covers</label><p class="muted" id="${`rh-${a.id}`}">GitHub: owner/name or owner/*. Others: the account, zone or project ID. Use * for everything.</p>
    <input id="${`r-${a.id}`}" name="resources" required autocomplete="off" spellcheck="false" aria-describedby="${`rh-${a.id}`}">
    <label for="${`d-${a.id}`}">Days it lasts (leave empty for no end)</label><input id="${`d-${a.id}`}" name="days" type="number" min="1" max="3650" inputmode="numeric">
    <button class="main">Give permission</button></form></details>`}</li>`;
}

export function home(data, env) {
  const connections = data.connections.map((c) => ({ ...c, app: env.GITHUB_APP_SLUG }));
  return page('Nexus', html`<div class="row"><h1>Nexus</h1><div class="actions"><span>${data.name}</span>${button('/signout', {}, 'Sign out')}</div></div>
  <section class="${data.paused ? 'card alert' : 'card'}"><div class="row"><p>${data.paused ? html`<strong>All agents are paused.</strong> Nothing gets through until you resume them.` : 'Agents can use the permissions you gave them below.'}</p>
  ${data.paused ? button('/pause', { paused: 'no' }, 'Resume agents', 'main') : button('/pause', { paused: 'yes' }, 'Pause all agents', 'danger')}</div></section>
  <section><h2>Connected platforms</h2>${connections.length ? html`<ul class="card">${connections.map(connection)}</ul>` : html`<p>None yet.</p>`}
  <h3>Connect a platform</h3><ul class="card">${connectOptions(env)}</ul></section>
  <section><h2>Agents</h2><ul class="plain">${data.agents.map((a) => agentCard(a, data))}</ul>
  <form class="card stack" method="post" action="/agents/add"><label for="agent-name">Add an agent or workflow</label><input id="agent-name" name="name" required maxlength="60" autocomplete="off" placeholder="Jarvis"><button class="main">Add and show its key</button></form></section>
  <section><h2>History</h2>${data.audit.length ? html`<div class="scroll" tabindex="0" role="region" aria-label="History"><table><thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">What</th><th scope="col">On</th><th scope="col">Result</th></tr></thead>
  <tbody>${data.audit.map((r) => html`<tr><td>${when(r.at)}</td><td>${r.actor}</td><td>${r.action}</td><td>${r.target}</td><td>${r.outcome}</td></tr>`)}</tbody></table></div>` : html`<p>Nothing yet.</p>`}</section>
  ${eraseForm}`);
}
