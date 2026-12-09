// Quotes, backslashes and control characters: what JSON strings must escape.
// oxlint-disable-next-line no-control-regex
const NEEDS_ESCAPE = /["\\\u0000-\u001f]/;

/** A string as JSON: quoted as is unless it holds a quote, a backslash or a control character. */
export function quote(s: string): string {
  return NEEDS_ESCAPE.test(s) ? JSON.stringify(s) : `"${s}"`;
}

/** A sanitized value as JSON, without JSON.stringify for the common primitives. */
export function jsonValue(v: unknown): string {
  switch (typeof v) {
    case 'string':
      return quote(v);
    case 'number':
      return Number.isFinite(v) ? String(v) : 'null';
    case 'boolean':
      return v ? 'true' : 'false';
    default:
      return v === null || v === undefined ? 'null' : JSON.stringify(v);
  }
}
