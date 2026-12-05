import type { BunHandler } from './compiler';
import type { HttpMethod } from './types';

export type Routes = Record<string, Partial<Record<HttpMethod, BunHandler>>>;

const STATIC = 0;
const PARAM = 1;
const WILDCARD = 2;

interface Segment {
  kind: typeof STATIC | typeof PARAM | typeof WILDCARD;
  value: string;
}

interface CompiledPath {
  path: string;
  segments: Segment[];
  methods: Partial<Record<HttpMethod, BunHandler>>;
}

export interface Match {
  handler: BunHandler;
  params: Record<string, string>;
}

/**
 * Matches paths the way Bun.serve({ routes }) does, for in-process dispatch
 * (app.handle). Verified against Bun's router:
 * - exact paths: a trailing slash is a different path
 * - segment-by-segment precedence: static > :param > *
 * - `/x/*` matches `/x/` and anything below it, but not `/x`
 * - params are percent-decoded; invalid UTF-8 becomes U+FFFD, as Bun documents
 * - matching is per method; HEAD falls back to GET; no match falls through (404)
 */
export class Router {
  private readonly paths: CompiledPath[];

  constructor(routes: Routes) {
    this.paths = Object.entries(routes).map(([path, methods]) => ({
      path,
      methods,
      segments: parse(path),
    }));
  }

  match(method: string, pathname: string): Match | undefined {
    const parts = pathname.split('/').slice(1);
    let best: { handler: BunHandler; params: Record<string, string>; rank: number[] } | undefined;
    for (const route of this.paths) {
      // Bun routes per method: a more specific path without this method must not
      // shadow a less specific one that has it (GET /users/me vs DELETE /users/:id).
      const handler =
        route.methods[method as HttpMethod] ?? (method === 'HEAD' ? route.methods.GET : undefined);
      if (!handler) continue;
      const result = matchPath(route.segments, parts);
      if (!result) continue;
      if (!best || outranks(result.rank, best.rank)) best = { handler, ...result };
    }
    return best && { handler: best.handler, params: best.params };
  }
}

function parse(path: string): Segment[] {
  // Like Bun, any final segment starting with '*' ('*', '*path') is a wildcard.
  return path
    .split('/')
    .slice(1)
    .map((value, i, all) =>
      value.startsWith('*') && i === all.length - 1
        ? { kind: WILDCARD, value }
        : value.startsWith(':')
          ? // Like Bun, a segment is named after its last ':' ('/:from-:to' → to).
            { kind: PARAM, value: value.slice(value.lastIndexOf(':') + 1) }
          : { kind: STATIC, value },
    );
}

function matchPath(
  segments: Segment[],
  parts: string[],
): { params: Record<string, string>; rank: number[] } | undefined {
  const params: Record<string, string> = {};
  const rank: number[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (seg.kind === WILDCARD) {
      // `*` must be last and consumes the rest, which needs at least one (possibly empty) segment.
      if (i !== segments.length - 1 || parts.length <= i) return undefined;
      rank.push(WILDCARD);
      return { params, rank };
    }
    const part = parts[i];
    if (part === undefined) return undefined;
    if (seg.kind === STATIC) {
      if (part !== seg.value) return undefined;
    } else {
      if (part === '') return undefined;
      params[seg.value] = decodeParam(part);
    }
    rank.push(seg.kind);
  }
  return parts.length === segments.length ? { params, rank } : undefined;
}

/** Lower kind wins at the first differing segment (static beats param beats wildcard). */
function outranks(a: number[], b: number[]): boolean {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! < b[i]!;
  }
  return a.length > b.length;
}

const encoder = new TextEncoder();

/**
 * Percent-decode a path segment exactly as Bun does for route params (probed and fuzzed
 * against Bun.serve): `%XX` is a byte; `%` followed by two characters that aren't hex is
 * one U+FFFD (`%zz` → `�`); a `%` with fewer than two characters left is U+FFFD on its own
 * (`a%2` → `a�2`). Bytes then decode as UTF-8, where an ill-formed sequence (overlong,
 * surrogate, out of range, truncated) becomes a single U+FFFD and a BOM is kept.
 */
/** @internal Also used to check per-request middleware decisions against Bun's params. */
export function decodeParam(part: string): string {
  if (!part.includes('%')) return part;
  try {
    return decodeURIComponent(part);
  } catch {
    const bytes: number[] = [];
    for (let i = 0; i < part.length; i++) {
      if (part[i] !== '%') {
        const cp = part.codePointAt(i)!;
        for (const b of encoder.encode(String.fromCodePoint(cp))) bytes.push(b);
        if (cp > 0xffff) i++;
      } else if (part.length - i < 3) {
        bytes.push(INVALID);
      } else {
        const hex = part.slice(i + 1, i + 3);
        bytes.push(/^[0-9a-fA-F]{2}$/.test(hex) ? parseInt(hex, 16) : INVALID);
        i += 2;
      }
    }
    return decodeUtf8(bytes);
  }
}

/** Marks a malformed escape in the byte stream; never a continuation byte, so it can't join a sequence. */
const INVALID = -1;

function decodeUtf8(bytes: number[]): string {
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const lead = bytes[i]!;
    if (lead >= 0 && lead < 0x80) {
      out += String.fromCharCode(lead);
      i++;
      continue;
    }
    // Sequence length from the lead byte; anything else (continuation byte, 0xF8+, a bad escape) is one U+FFFD.
    const len =
      lead >= 0xc0 && lead < 0xe0
        ? 2
        : lead >= 0xe0 && lead < 0xf0
          ? 3
          : lead >= 0xf0 && lead < 0xf8
            ? 4
            : 1;
    let cp = len === 2 ? lead & 0x1f : len === 3 ? lead & 0x0f : lead & 0x07;
    let n = 1;
    while (n < len && i + n < bytes.length && bytes[i + n]! >= 0x80 && bytes[i + n]! < 0xc0) {
      cp = (cp << 6) | (bytes[i + n]! & 0x3f);
      n++;
    }
    const min = len === 2 ? 0x80 : len === 3 ? 0x800 : 0x10000;
    const valid =
      len > 1 && n === len && cp >= min && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff);
    out += valid ? String.fromCodePoint(cp) : '\ufffd';
    i += n;
  }
  return out;
}
