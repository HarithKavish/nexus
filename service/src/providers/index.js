import { cloudflare } from './cloudflare.js';
import { github } from './github.js';
import { atlas, neon } from './keys.js';
import { vercel } from './vercel.js';

const ADAPTERS = { github, cloudflare, vercel, neon, atlas };
export const adapter = (id) => ADAPTERS[id];
