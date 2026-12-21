import { decodeParam } from '../router/decode-param';
import { fitsTemplate, hasAmbiguousSegments, isWildcard, segments } from './route-matching';

/** One route-template segment, read once at boot. */
type Seg = { kind: 'wild' } | { kind: 'param'; name: string } | { kind: 'literal'; text: string };

/**
 * Builds the check that a normalized request path is unambiguous and still fits `template`,
 * the route Bun chose from the raw path. Same answer as hasAmbiguousSegments + fitsTemplate,
 * but the template is split once, and a plain path (no '.', '%' or '\\', the usual case) is
 * walked in place, without splitting or decoding it.
 */
export function templateCheck(
  template: string,
): (path: string, params: Record<string, string> | undefined) => boolean {
  const segs: Seg[] = [...segments(template)].map((s) =>
    isWildcard(s)
      ? { kind: 'wild' }
      : s.startsWith(':')
        ? { kind: 'param', name: s.slice(s.lastIndexOf(':') + 1) }
        : { kind: 'literal', text: decodeParam(s) },
  );

  return (path, params) => {
    if (!isPlain(path)) {
      return !hasAmbiguousSegments(path) && fitsTemplate(template, path, params, decodeParam);
    }

    // segments(): trailing slashes don't count, and '/' alone has no segments.
    let end = path.length;

    while (end > 1 && path.charCodeAt(end - 1) === 47) end--;

    if (end <= 1) end = 0;

    let pos = 1;

    for (const seg of segs) {
      if (seg.kind === 'wild') return true; // only ever final in a route definition

      if (pos > end) return false;

      let next = path.indexOf('/', pos);

      if (next === -1 || next > end) next = end;

      if (seg.kind === 'param') {
        // A plain part decodes to itself: it must equal what Bun read from the raw path.
        const value = params?.[seg.name];

        if (next === pos) return false;

        if (params && (value === undefined || !sameAt(path, pos, next, value))) return false;
      } else if (!sameAt(path, pos, next, seg.text)) {
        return false;
      }

      pos = next + 1;
    }

    return pos > end;
  };
}

/** No '.', '%' or '\\' anywhere, and no leading '//': nothing to decode or resolve. */
function isPlain(path: string): boolean {
  if (path.charCodeAt(1) === 47) return false;

  for (let i = 0; i < path.length; i++) {
    const c = path.charCodeAt(i);

    if (c === 46 || c === 37 || c === 92) return false;
  }

  return true;
}

/** path.slice(from, to) === text, without the slice. */
function sameAt(path: string, from: number, to: number, text: string): boolean {
  return to - from === text.length && path.startsWith(text, from);
}

/**
 * For a fixed middleware plan, a check that needs no URL: when every param Bun read from the
 * raw path is plain (non-empty, see isPlainValue), the raw path is the template's literal
 * segments with plain values between them, which normalizing leaves as it is, so the request
 * fits. Undefined when the template can't be checked that way (a wildcard, which Bun doesn't
 * put in params, or a literal that is a dot-segment or has '%', '\\', '#' or '?'); else false
 * sends the request on to the full check.
 */
export function paramsCheck(
  template: string,
): ((params: Record<string, string> | undefined) => boolean) | undefined {
  const segs = segments(template);
  const names: string[] = [];

  for (const s of segs) {
    if (isWildcard(s) || s.includes('*')) return undefined;

    if (s.startsWith(':')) names.push(s.slice(s.lastIndexOf(':') + 1));
    else if (s === '' || s === '.' || s === '..' || /[%\\#?]/.test(s)) return undefined;
  }

  // A repeated name ('/:id/x/:id') leaves one value in params for two segments.
  if (names.length === 0 || new Set(names).size !== names.length) return undefined;

  return (params) => {
    if (params === undefined) return false;

    for (const name of names) {
      const value = params[name];

      if (value === undefined || value === '' || !isPlainValue(value)) return false;
    }

    return true;
  };
}

/**
 * Only characters a URL path keeps as they are: ASCII letters, digits and "-._~!$&'()*+,;=:@",
 * less '.', so no dot-segment, '%', '\\', '/', '#' or '?' (and nothing a URL parser strips).
 */
function isPlainValue(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);

    if (c >= 128 || PLAIN[c] !== 1) return false;
  }

  return true;
}

const PLAIN = new Uint8Array(128);

for (const c of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_~!$&'()*+,;=:@") {
  PLAIN[c.charCodeAt(0)] = 1;
}
