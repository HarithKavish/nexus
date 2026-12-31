// The games Store offers. They live in a private repository, which Nexus reads as itself, so the
// people who download them never need, or get, any access to it.
//
// catalog.json says which games there are. Each version of a game is a release with the APK
// attached, tagged `<slug>-v<version name>-<version code>`.
//
// A game reaches people other than the owner only when its entry says `"shared": true`. Leaving it
// out keeps the game private, because most of the archive is not ours to hand out.

import { ownToken } from './providers/github.js';
import { ask } from './providers/shared.js';
import { Refused } from './refused.js';

const API = 'https://api.github.com/repos/';
const RAW = 'application/vnd.github.raw+json';
const PAGES = 10;

const tokens = new WeakMap();   // env -> the token in use, so a page of icons does not mint one each

async function read(ctx) {
  const { env, now } = ctx;
  let t = tokens.get(env);
  if (!t || t.expires < now() + 5 * 60_000) { t = await ownToken(ctx, env.GAMES_REPOSITORY); tokens.set(env, t); }
  return (accept) => ({ headers: { authorization: `Bearer ${t.token}`, accept } });
}

const at = (env, path) => `${API}${env.GAMES_REPOSITORY}/${path}`;
const missing = () => new Refused(404, 'game', 'There is no such game.');

async function catalogue(ctx, as, sub) {
  const { games } = await ask(ctx.fetch, 'GitHub', at(ctx.env, 'contents/catalog.json'), as(RAW), { rejected: [] });
  const owner = !!sub && sub === ctx.env.GAMES_OWNER;
  return (Array.isArray(games) ? games : []).filter((g) => /^[a-z0-9-]+$/.test(g?.slug || '') && (owner || g.shared === true));
}

/** The published versions of `games`, each with its one APK. */
async function versions(ctx, as, games) {
  const found = [];
  for (let page = 1; page <= PAGES; page++) {
    const list = await ask(ctx.fetch, 'GitHub', at(ctx.env, `releases?per_page=100&page=${page}`), as('application/json'), { rejected: [] });
    for (const r of list) {
      const tag = /^([a-z0-9-]+)-v(.+)-(\d+)$/.exec(r.tag_name || '');
      const apk = (r.assets || []).find((a) => a.name.endsWith('.apk') && a.state === 'uploaded');
      if (tag && apk && !r.draft && !r.prerelease && games.some((g) => g.slug === tag[1])) {
        found.push({ slug: tag[1], version: tag[2], code: Number(tag[3]), size: apk.size, notes: r.body || '', file: apk.id });
      }
    }
    if (list.length < 100) break;
  }
  return found;
}

/** The games this person may have, each with its newest version, or null when none is out yet. */
export async function listGames(ctx, sub) {
  const as = await read(ctx);
  const games = await catalogue(ctx, as, sub);
  const all = games.length ? await versions(ctx, as, games) : [];
  return games.map((g) => {
    const newest = all.filter((v) => v.slug === g.slug).sort((a, b) => b.code - a.code)[0];
    return {
      slug: g.slug, name: g.name, tagline: g.tagline, category: g.category, accent: g.accent, description: g.description,
      package_name: g.package_name, requirements: g.requirements, icon: `/v1/games/${g.slug}/icon`,
      build: newest ? { version: newest.version, version_code: newest.code, size: newest.size, notes: newest.notes, file: `/v1/games/${g.slug}/apk/${newest.file}` } : null,
    };
  });
}

/** One file of a game this person may have: its icon, or the APK of one version. */
export async function gameFile(ctx, sub, slug, what, id) {
  const as = await read(ctx);
  const game = (await catalogue(ctx, as, sub)).find((g) => g.slug === slug);
  if (!game) throw missing();
  if (what === 'icon') {
    const res = await fetchFrom(ctx, at(ctx.env, `contents/games/${slug}/icon.png`), as(RAW));
    if (res.status === 404) throw missing();
    if (!res.ok) throw new Refused(502, 'platform_error', `GitHub answered ${res.status}.`);
    return new Response(res.body, { headers: { 'content-type': 'image/png', 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' } });
  }
  // The number alone would name any file in the repository, so it must be this game's.
  if (!(await versions(ctx, as, [game])).some((v) => String(v.file) === id)) throw missing();
  const res = await fetchFrom(ctx, at(ctx.env, `releases/assets/${id}`), as('application/octet-stream'));
  // GitHub points to its file server with an address that opens this one file for a few minutes.
  // The phone goes there itself; the token is not part of that address.
  const to = res.headers.get('location');
  if (res.status !== 302 || !to || !/^https:\/\/[a-z0-9.-]+\.githubusercontent\.com\//.test(to)) throw new Refused(502, 'platform_error', `GitHub answered ${res.status}.`);
  return new Response(null, { status: 302, headers: { location: to, 'cache-control': 'no-store' } });
}

async function fetchFrom(ctx, url, { headers }) {
  try { return await ctx.fetch(url, { redirect: 'manual', headers: { 'user-agent': 'harithkavish-nexus', ...headers } }); }
  catch { throw new Refused(502, 'platform_down', 'GitHub could not be reached.'); }
}
