# Nexus service

Connections and permissions for the ecosystem, at `connect.harithkavish.com`.

- **The HarithKavish Account says who you are.** Passkeys, Google and any later sign-in method
  live there. Nexus never sees them.
- **Nexus says what may be done on your behalf.** You connect a platform once, then choose what
  each agent or workflow may do with it. You can take a permission back, stop one agent, or pause
  all of them.

One Cloudflare Worker. No dependencies and no build step. The pages have no JavaScript.

## Keeping people apart

| Risk | What prevents it |
| --- | --- |
| A query returns someone else's rows | There are no shared tables. Each person has their own database (a Durable Object named by their Account ID), and it refuses any other ID. |
| A stored credential is copied to another person or connection | It is encrypted with a key derived for that person, and bound to that connection. It does not open anywhere else. |
| An agent key is used on someone else | The key is signed, and names the one person whose vault it opens. |
| A connection is planted on someone | Whoever starts connecting must be the one who finishes. |
| Another site, or another subdomain, sends a form | The request's origin must be this host. |
| An organisation is lent out by someone who only belongs to it | Only organisations you administer count. This is read again after 24 hours. |

`USERS` lists who is let in while `SIGNUPS` is `closed`. It is checked on every request.

`OPEN_APPS` lists the phone apps that anyone with a HarithKavish Account may sign in to all the
same. Someone who is not on the list gets that far and no further: they can approve such an app and
remove it again, but cannot connect a platform or make an agent.

## What an agent can do

An agent sends `Authorization: Bearer nx_…`. The list of possible permissions is
`src/catalogue.js`; anything not in it is refused.

| Call | What it does |
| --- | --- |
| `GET /v1/me` | What this agent may do |
| `POST /v1/github/token` | Body: `{"repositories":["owner/name"],"permissions":{"contents":"read"}}`. Returns a GitHub token for exactly that. |
| `ANY /v1/proxy/<platform>/<path>` | Makes that API call on Cloudflare, Vercel, Neon or MongoDB Atlas and returns the answer |
| `DELETE /v1/me` | The agent gives up its key and permissions |
| `GET /v1/games` and the files it names | Only for Store, see below |

GitHub can narrow a token, so the agent gets one. The other platforms cannot, so theirs never
leaves Nexus. If two connections allow the same call, name one with `x-nexus-connection`.

**Limit to know:** a GitHub token already handed out works until it expires, up to one hour, even
after you take the permission back. Everything else stops at once.

## Our own phone apps

An app gets its agent key without anyone copying it. `src/apps.js` lists the apps and what each
gets.

1. The app makes a secret and opens `/apps/connect?app=…&challenge=…&state=…&device=…` in the
   browser. `challenge` is the SHA-256 of the secret, base64url.
2. The person signs in if needed, sees what the app would get, and allows it.
3. The page's button opens that one app (by its Android package) with a one-time `code`, valid for
   five minutes.
4. The app sends `POST /v1/apps/claim` with `{"code":"…","verifier":"<the secret>"}` and gets
   `{"key":"nx_…"}`. The key never passes through the browser.

The app then shows up on the Nexus page like any agent: stop it, remove it or read its history
there. It holds no platform permission. What it can do is `GET /v1/me`, which gives it the person's
name and picture, and the calls made for that one app.

### Store's games

The games are in a private repository (`GAMES_REPOSITORY`). Nexus reads it as itself, through its
own GitHub App, which must be installed there. People need no GitHub account and get no access to it.

| Call | What it returns |
| --- | --- |
| `GET /v1/games` | The games this person may have, each with its newest version |
| `GET /v1/games/<slug>/icon` | The icon |
| `GET /v1/games/<slug>/apk/<id>` | A redirect to GitHub's file server, good for a few minutes |

`GAMES_OWNER` sees every game. Everyone else sees only those with `"shared": true` in the
repository's `catalog.json`, and the same rule guards each icon and download. **Share only games you
have the right to give to other people.**

## Setting it up

Needs Node 22.13 or later. Run these in `service/`. No secret is shown or written to a file.
Steps 2 to 4 also work before the first deployment: storing the first secret makes an empty
Worker, and one release can then carry everything.

1. **Deploy:** a push to `main` does it. The fleet (HarithKavish/ci) runs the tests and deploys, as
   `.fleet/pipeline.json` says; the commit shows `fleet/deploy`. Until step 7 it lets nobody in.
2. **Encryption key:** `npm run setup keys`
3. **Shared secret with the Account:** run `npx vercel link` once in the account repository, then
   `npm run setup account ../../account`. The Account reads it at its next deployment.
4. **GitHub:** `npm run setup github`, open the address it prints, press the button. It
   writes the app's IDs to `wrangler.toml`.
5. **Cloudflare:** in the `harithkavish` account, create an OAuth client with the redirect address
   `https://connect.harithkavish.com/connect/cloudflare/callback`. Choose read access to accounts,
   Workers, KV, R2, Pages and zones, and edit access to D1 and DNS. Put its client ID and the
   scope names, plus `offline_access`, in `wrangler.toml`. Then
   `npx wrangler secret put CLOUDFLARE_CLIENT_SECRET`.
6. **Vercel:** create an integration with the redirect address
   `https://connect.harithkavish.com/connect/vercel/callback` and read access to projects,
   deployments, domains, environment variables and the team. Put its client ID and slug in
   `wrangler.toml`. Then `npx wrangler secret put VERCEL_CLIENT_SECRET`.
7. **Let yourself in:** sign in once. The page shows your account ID. Put it in `USERS`. Then
   release everything steps 4 to 7 put in `wrangler.toml` together: one pull request, one deploy.
8. **Neon and MongoDB Atlas** give apps only to approved partners, so for these you paste a
   credential on the Nexus page: a Neon API key, and an Atlas service account with "Organization
   Read Only".

Any platform can be left for later. It shows as "Not set up in Nexus yet".

If `NEXUS_KEYS` is lost, stored connections cannot be read and everyone connects again. To rotate
it, add a higher-numbered key and keep the old one.

## Working on it

`npm test` runs everything against a real SQLite database with the platforms faked. `npm run build`
checks that the Worker bundles.
