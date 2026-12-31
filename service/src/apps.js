// Our own phone apps that may ask for access. An app cannot say what it wants: that is written
// here, so the page a person approves and what the app then gets are always the same thing.
//
// `package` is the Android package the answer goes back to. Android lets only the app installed
// under that name have it, so another app cannot ask in this one's name and collect the answer.

export const APPS = {
  store: {
    name: 'Store', package: 'com.harithkavish.store', reason: 'It lists and downloads your games from there.',
    provider: 'github', capability: 'contents:read', resources: ['HarithKavish/game-archive'],
  },
};

const app = (id) => (Object.hasOwn(APPS, id) ? APPS[id] : null);

/** What an app sent along, or null when any of it is not what our apps send. */
export function readAsk(params) {
  const ask = { app: params.get('app') || '', challenge: params.get('challenge') || '', state: params.get('state') || '', device: cleanDevice(params.get('device')) };
  return app(ask.app) && /^[\w-]{43}$/.test(ask.challenge) && /^[\w-]{16,128}$/.test(ask.state) ? ask : null;
}

/** The phone's own name for itself. Only ever shown, and only as plain letters. */
export const cleanDevice = (name) => String(name || '').replace(/[^A-Za-z0-9 .-]/g, '').trim().slice(0, 30).trim();

/** The connection that reaches everything the app needs, if there is one. */
export function connectionFor(id, connections) {
  const { provider, resources } = APPS[id];
  const owners = resources.map((r) => r.split('/')[0].toLowerCase());
  return connections.find((c) => c.provider === provider && c.status === 'active'
    && owners.every((o) => (c.detail.installations || []).some((i) => i.owner.toLowerCase() === o))) || null;
}

/** An Android link that opens this one app and no other. */
export function returnLink(id, fields) {
  const p = APPS[id].package;
  return `intent://connected?${new URLSearchParams(fields)}#Intent;scheme=${p};package=${p};end`;
}
