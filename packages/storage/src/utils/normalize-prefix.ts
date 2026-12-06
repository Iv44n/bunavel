/** Prefixes and startAfter get the same leading-slash and backslash handling as keys (a trailing `/` is kept). */
export const normalizePrefix = (value: string): string =>
  value.replace(/\\/g, '/').replace(/^\/+/, '');
