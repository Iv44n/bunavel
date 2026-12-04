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
 * - params are percent-decoded
 * - matching is per method; HEAD falls back to GET; no match falls through (404)
 */
export class Router {
  private readonly paths: CompiledPath[];

  constructor(routes: Routes) {
    this.paths = Object.entries(routes).map(([path, methods]) => ({ path, methods, segments: parse(path) }));
  }

  match(method: string, pathname: string): Match | undefined {
    const parts = pathname.split('/').slice(1);
    let best: { handler: BunHandler; params: Record<string, string>; rank: number[] } | undefined;
    for (const route of this.paths) {
      // Bun routes per method: a more specific path without this method must not
      // shadow a less specific one that has it (GET /users/me vs DELETE /users/:id).
      const handler = route.methods[method as HttpMethod] ?? (method === 'HEAD' ? route.methods.GET : undefined);
      if (!handler) continue;
      const result = matchPath(route.segments, parts);
      if (!result) continue;
      if (!best || outranks(result.rank, best.rank)) best = { handler, ...result };
    }
    return best && { handler: best.handler, params: best.params };
  }
}

function parse(path: string): Segment[] {
  return path
    .split('/')
    .slice(1)
    .map((value) => (value === '*' ? { kind: WILDCARD, value } : value.startsWith(':') ? { kind: PARAM, value: value.slice(1) } : { kind: STATIC, value }));
}

function matchPath(segments: Segment[], parts: string[]): { params: Record<string, string>; rank: number[] } | undefined {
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
      try {
        params[seg.value] = decodeURIComponent(part);
      } catch {
        params[seg.value] = part;
      }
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
