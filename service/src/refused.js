/** A refusal the caller may see: its message never holds a secret. Anything else is a plain 500. */
export class Refused extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
