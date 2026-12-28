import { DurableObject } from 'cloudflare:workers';
import { createApp } from './app.js';
import { Refused } from './refused.js';
import { METHODS, Vault } from './vault.js';

/** One person's vault. Its name is their Account subject. */
export class PersonVault extends DurableObject {
  constructor(state, env) {
    super(state, env);
    this.vault = new Vault({ sql: state.storage.sql, env, fetch: (...a) => fetch(...a) });
  }

  // A refusal crosses as data: a thrown error would lose its status on the way.
  async call(sub, method, args = {}) {
    if (!METHODS.has(method)) return { refused: { status: 400, code: 'method', message: 'No such call.' } };
    try {
      const value = await this.vault[method](sub, args);
      if (method === 'erase') await this.ctx.storage.deleteAll();
      return { value };
    } catch (e) {
      if (e instanceof Refused) return { refused: { status: e.status, code: e.code, message: e.message } };
      throw e;
    }
  }
}

export default {
  fetch(request, env) {
    const vault = async (sub, method, args) => {
      const r = await env.VAULT.get(env.VAULT.idFromName(sub)).call(sub, method, args);
      if (r.refused) throw new Refused(r.refused.status, r.refused.code, r.refused.message);
      return r.value;
    };
    return createApp(env, { vault, fetch: (...a) => fetch(...a) })(request);
  },
};
