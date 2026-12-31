// Everything secret goes through here. Web Crypto only, so it runs the same in Workers and Node.
//
// NEXUS_KEYS is a JSON object of version -> base64 32-byte key, e.g. {"1":"..."}. The highest
// version encrypts; older ones still decrypt, so a key can be rotated without losing anything.
//
// Each person's credentials are sealed under a key derived for that person alone, and bound to
// the connection they belong to. A sealed value copied to another person, or to another
// connection, does not open.

const enc = new TextEncoder();
const dec = new TextDecoder();

export const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
export const random = (bytes = 32) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));
export const sha256 = async (text) => b64url(await crypto.subtle.digest('SHA-256', enc.encode(text)));

export function same(a, b) {
  const x = enc.encode(String(a));
  const y = enc.encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ (y[i % (y.length || 1)] ?? 0);
  return diff === 0;
}

function masterKeys(env) {
  let keys;
  try { keys = JSON.parse(env.NEXUS_KEYS || ''); } catch { throw new Error('NEXUS_KEYS is missing or not JSON'); }
  const versions = Object.keys(keys).map(Number).filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => b - a);
  if (!versions.length) throw new Error('NEXUS_KEYS holds no key');
  return { keys, versions };
}

async function derive(env, version, info, algorithm, usages) {
  const { keys } = masterKeys(env);
  if (!keys[version]) throw new Error(`No encryption key version ${version}`);
  const raw = unb64url(keys[version]);
  if (raw.length !== 32) throw new Error('An encryption key must be 32 bytes');
  const base = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('nexus'), info: enc.encode(info) }, base, algorithm, false, usages);
}

const vaultKey = (env, version, sub) => derive(env, version, `vault:${sub}`, { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']);

export async function seal(env, sub, connection, value) {
  const version = masterKeys(env).versions[0];
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(`${sub}|${connection}`) },
    await vaultKey(env, version, sub), enc.encode(JSON.stringify(value)));
  return `${version}.${b64url(iv)}.${b64url(data)}`;
}

export async function open(env, sub, connection, sealed) {
  const [version, iv, data] = String(sealed).split('.');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64url(iv), additionalData: enc.encode(`${sub}|${connection}`) },
    await vaultKey(env, Number(version), sub), unb64url(data));
  return JSON.parse(dec.decode(plain));
}

// --- signed values: session cookies, sign-in state, agent keys ------------------------------
// `purpose` keeps one kind of signed value from being accepted as another.

const signKey = (env, version, purpose) => derive(env, version, `sign:${purpose}`, { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign', 'verify']);

export async function sign(env, purpose, value) {
  const version = masterKeys(env).versions[0];
  const body = b64url(enc.encode(JSON.stringify(value)));
  const mac = await crypto.subtle.sign('HMAC', await signKey(env, version, purpose), enc.encode(body));
  return `${version}.${body}.${b64url(mac)}`;
}

/** The value, or null for anything not signed here for this purpose. */
export async function unsign(env, purpose, text) {
  try {
    const [version, body, mac, extra] = String(text || '').split('.');
    if (!mac || extra !== undefined) return null;
    const ok = await crypto.subtle.verify('HMAC', await signKey(env, Number(version), purpose), unb64url(mac), enc.encode(body));
    return ok ? JSON.parse(dec.decode(unb64url(body))) : null;
  } catch { return null; }
}
