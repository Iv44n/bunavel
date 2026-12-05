import type { Class } from '@bunavel/core';
import type { Context } from './context';
import { decodeParam } from './router';
import type { HttpMethod } from './types';

const METHODS: readonly string[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

/** Runs the rest of the chain and resolves to the final response (errors already turned into responses). */
export type Next = () => Response | Promise<Response>;

/**
 * Class middleware, resolved through DI in the module that applies it (Nest's NestMiddleware).
 * Return a Response to answer early, or call `next()` and return (or adjust) its response:
 *
 *   @Injectable()
 *   class RequestId implements Middleware {
 *     async use(ctx: Context, next: Next) {
 *       const res = await next();
 *       res.headers.set('x-request-id', crypto.randomUUID());
 *       return res;
 *     }
 *   }
 *
 * Returning nothing after calling `next()` uses its response, so Express-style
 * `next(); return;` works. Plain values are serialized like handler return values.
 */
export interface Middleware {
  use(ctx: Context, next: Next): unknown;
}

/** Function middleware: `(ctx, next) => ...`, same contract as Middleware.use. */
export type MiddlewareFunction = (ctx: Context, next: Next) => unknown;

export type MiddlewareItem = Class<Middleware> | Middleware | MiddlewareFunction;

/**
 * Which routes a middleware applies to:
 * - a path pattern: `'/cats'`, `'/cats/:id'` (`:x` matches any segment), `'/admin/*'`
 *   (the path itself and everything under it), `'*'` (every route)
 * - a controller class: all of its routes
 * - `{ path, method }`: a pattern limited to one method
 *
 * Patterns describe request paths, as in Express: `'/files/private/*'` applies to those
 * requests even on a route defined as `'/files/:bucket/:key'` (checked per request there).
 */
export type RouteTarget = string | Class | { path: string; method?: HttpMethod };

/** Implement on a module to register middleware (Nest's NestModule). */
export interface ConfiguresMiddleware {
  configure(consumer: MiddlewareConsumer): void;
}

/** @internal One apply(...).forRoutes(...) call. */
export interface MiddlewareGroup {
  items: MiddlewareItem[];
  include: RouteTarget[];
  exclude: RouteTarget[];
}

export interface MiddlewareConfigProxy {
  /** Skip these routes (path patterns or `{ path, method }`). */
  exclude(...routes: Array<string | { path: string; method?: HttpMethod }>): MiddlewareConfigProxy;
  /** Apply to these routes; returns the consumer for the next apply(). */
  forRoutes(...routes: RouteTarget[]): MiddlewareConsumer;
}

export class MiddlewareConsumer {
  /** @internal */
  readonly groups: MiddlewareGroup[] = [];

  /** Middleware run in the order given, before guards, interceptors and the handler. */
  apply(...items: MiddlewareItem[]): MiddlewareConfigProxy {
    if (items.length === 0) throw new Error('consumer.apply() needs at least one middleware');
    for (const item of items) checkItem(item, 'consumer.apply');
    const exclude: RouteTarget[] = [];
    const proxy: MiddlewareConfigProxy = {
      exclude: (...routes) => {
        for (const r of routes) checkTarget(r, 'exclude');
        exclude.push(...routes);
        return proxy;
      },
      forRoutes: (...routes) => {
        if (routes.length === 0) throw new Error('forRoutes() needs at least one route');
        for (const r of routes) checkTarget(r, 'forRoutes');
        this.groups.push({ items, include: routes, exclude });
        return this;
      },
    };
    return proxy;
  }
}

/** A method-less target matches every method; a GET target also covers HEAD (Bun serves HEAD with GET). */
export function methodMatches(
  target: string | { path: string; method?: HttpMethod },
  method: string,
): boolean {
  if (typeof target === 'string' || target.method === undefined) return true;
  return target.method === method || (target.method === 'GET' && method === 'HEAD');
}

export function pathOf(target: string | { path: string }): string {
  return typeof target === 'string' ? target : target.path;
}

/** '*' (or '/*', '{*x}', ...): matches every path. */
export function isCatchAll(pattern: string): boolean {
  const segs = segments(pattern);
  return segs.length === 1 && isWildcard(segs[0]!);
}

let lastPath = '';
let lastSegments: string[] = [];

function segments(path: string): string[] {
  // A one-entry cache: repeated checks of the same path in a row reuse the split.
  if (path === lastPath) return lastSegments;
  const p = path.startsWith('/') ? path : `/${path}`;
  // Trim trailing slashes with a loop: /\/+$/ is quadratic on a long run of '/'.
  let end = p.length;
  while (end > 1 && p.charCodeAt(end - 1) === 47) end--;
  const out = end <= 1 ? [] : p.slice(1, end).split('/');
  lastPath = path;
  lastSegments = out;
  return out;
}

/** '*', '*splat', '{*splat}' and '(.*)' all mean "the rest" (Nest/path-to-regexp spellings). */
const isWildcard = (seg: string) => /^(\*\w*|\{\*\w+\}|\(\.\*\))$/.test(seg);

/** Matches a pattern against a route template ('/cats/:id'): ':x' never matches a template wildcard. */
export function patternMatches(pattern: string, path: string): boolean {
  return matchSegments(segments(pattern), segments(path), true);
}

function matchSegments(pat: string[], route: string[], template: boolean): boolean {
  for (let i = 0; i < pat.length; i++) {
    const seg = pat[i]!;
    if (isWildcard(seg)) return true; // trailing (checked at configure time): this path and below
    const part = route[i];
    if (part === undefined) return false;
    if (seg.startsWith(':')) {
      // In template mode a ':x' pattern never covers a template wildcard ('*', '*path').
      if (template ? isWildcard(part) : part === '') return false;
    } else if (seg !== part) return false;
  }
  return pat.length === route.length;
}

// --------------------------------------------------------------- per-route decisions

/** How a target relates to a route: decided at boot, or only per request. */
export type Decision = 'always' | 'never' | 'maybe';

/** What a target is decided against. */
export interface RouteShape {
  /** Methods this handler serves (a GET controller route also serves HEAD). */
  methods: readonly string[];
  /** Route definition ('/cats/:id', '/up/*'), or undefined when any path can arrive (404). */
  template: string | undefined;
  controller: Function | undefined;
}

/**
 * Patterns mean "request paths they match", as in Express. Against a route definition a
 * target either always applies (it covers every path the route serves), never applies
 * (disjoint), or depends on the concrete request (e.g. '/files/private/*' on
 * '/files/:bucket/:key', or anything on a mount's '/x/*').
 */
export function decide(target: RouteTarget, route: RouteShape): Decision {
  if (typeof target === 'function') return route.controller === target ? 'always' : 'never';
  const methods = route.methods.filter((m) => methodMatches(target, m));
  if (methods.length === 0) return 'never';
  const byMethod: Decision = methods.length === route.methods.length ? 'always' : 'maybe';
  const pattern = pathOf(target);
  const byPath: Decision = isCatchAll(pattern)
    ? 'always'
    : route.template === undefined
      ? 'maybe'
      : overlap(segments(pattern), segments(route.template));
  if (byPath === 'never') return 'never';
  return byMethod === 'always' && byPath === 'always' ? 'always' : 'maybe';
}

function overlap(pat: string[], tpl: string[]): Decision {
  if (matchSegments(pat, tpl, true)) return 'always';
  for (let i = 0; i < pat.length; i++) {
    const p = pat[i]!;
    const t = tpl[i];
    if (isWildcard(p)) return 'maybe'; // covers part of what the template serves
    if (t === undefined) return 'never';
    if (isWildcard(t)) return 'maybe'; // the template's trailing wildcard serves anything below
    if (t.startsWith(':') || p.startsWith(':')) continue;
    if (decodeSegment(p) !== decodeSegment(t)) return 'never';
  }
  // Same prefix and no wildcard reached: only paths of the template's own length exist.
  return pat.length === tpl.length || (pat.length < tpl.length && isWildcard(tpl[pat.length]!))
    ? 'maybe'
    : 'never';
}

/**
 * Per-request check of a 'maybe' target. Request paths may be percent-encoded: an include
 * applies if the raw or the decoded path matches; an exclude only if both do, so encoding
 * can't be used to dodge an include or to claim an exclude.
 */
export function requestMatches(
  target: RouteTarget,
  method: string,
  path: string,
  as: 'include' | 'exclude',
): boolean {
  if (typeof target === 'function') return false; // decided at boot
  if (!methodMatches(target, method)) return false;
  const pat = canonical(pathOf(target));
  const raw = segments(path);
  // Compare raw to raw (patterns in req.url's encoding) and decoded to decoded.
  const rawHit = matchSegments(pat.raw, raw, false);
  const decodedHit = matchSegments(pat.decoded, raw.map(decodeSegment), false);
  if (as === 'exclude') return rawHit && decodedHit;
  // Includes also try the fully decoded path re-split, since Bun decodes '%2F' inside a param.
  // Bun's own param decoder (never throws; bad bytes become U+FFFD), so a stray '%ff' can't
  // stop a valid escape ('%c3%a9') from decoding.
  return (
    rawHit ||
    decodedHit ||
    matchSegments(pat.decoded, segments(raw.map(decodeParam).join('/')), false)
  );
}

const canonicalCache = new Map<string, { raw: string[]; decoded: string[] }>();

/**
 * A pattern's segments as they appear in req.url (Bun percent-encodes 'é' and '^') and
 * decoded. Params and wildcards are kept as written.
 */
function canonical(pattern: string): { raw: string[]; decoded: string[] } {
  let hit = canonicalCache.get(pattern);
  if (!hit) {
    const raw = segments(pattern).map((seg) =>
      seg.startsWith(':') || isWildcard(seg) ? seg : encodeLikeUrl(seg),
    );
    hit = { raw, decoded: raw.map(decodeSegment) };
    canonicalCache.set(pattern, hit);
  }
  return hit;
}

function encodeLikeUrl(seg: string): string {
  try {
    return new URL(`http://h/${seg}`).pathname.slice(1);
  } catch {
    return seg;
  }
}

/**
 * True when a path still holds a '.'/'..' segment (raw or '%2e') or a backslash: Bun leaves
 * those in req.url when it can't parse the Host, and routes on them either way.
 */
export function hasAmbiguousSegments(path: string): boolean {
  // '\\' is a separator to URL parsers; '//x' would be read as a host by new URL(url, base).
  if (path.includes('\\') || path.startsWith('//')) return true;
  for (const seg of segments(path)) {
    const d = seg.length <= 6 ? decodeSegment(seg) : seg;
    if (d === '.' || d === '..') return true;
  }
  return false;
}

/**
 * Whether a normalized request path still fits the route Bun chose from the raw path
 * ('/metrics/..' routes to '/metrics/*' but normalizes to '/').
 */
export function fitsTemplate(
  template: string,
  path: string,
  params: Record<string, string> | undefined,
  decode: (segment: string) => string,
): boolean {
  const tpl = segments(template);
  const parts = segments(path);
  for (let i = 0; i < tpl.length; i++) {
    const seg = tpl[i]!;
    if (isWildcard(seg)) return true; // only ever final in a route definition
    const part = parts[i];
    if (part === undefined) return false;
    if (seg.startsWith(':')) {
      if (part === '') return false;
      // Bun fills params from the raw path, naming a segment after its last ':' ('/:from-:to'
      // → { to }). Each must equal what the normalized path holds there, so
      // '/files/private/..\\public\\x' can't pass as '/files/public/x'.
      if (params && decode(part) !== params[seg.slice(seg.lastIndexOf(':') + 1)]) return false;
    } else if (decode(part) !== decode(seg)) {
      return false; // Bun re-encodes some characters in req.url ('^' → '%5E'): compare decoded
    }
  }
  return tpl.length === parts.length;
}

function decodeSegment(seg: string): string {
  if (!seg.includes('%')) return seg;
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

function checkTarget(target: unknown, where: string): void {
  if (typeof target === 'function') return;
  const path =
    typeof target === 'string'
      ? target
      : typeof target === 'object' &&
          target !== null &&
          typeof (target as { path?: unknown }).path === 'string'
        ? (target as { path: string }).path
        : undefined;
  if (path === undefined) {
    throw new Error(`${where}(): expected a path, a controller class or { path, method }`);
  }
  const segs = segments(path);
  segs.forEach((seg, k) => {
    if (isWildcard(seg)) {
      if (k !== segs.length - 1) {
        throw new Error(`${where}('${path}'): a wildcard is only allowed as the last segment`);
      }
    } else if (seg.startsWith(':') && !/^:\w+$/.test(seg)) {
      throw new Error(
        `${where}('${path}'): unsupported pattern segment '${seg}'. Params are plain ':name' ` +
          "(no ':id?', ':id+' or regex); list each path, or use a trailing '/*'",
      );
    } else if (/[*(){}]/.test(seg)) {
      // '/admin*', '/a/**', ':id(\\d+)' would otherwise be literal segments that match nothing.
      throw new Error(
        `${where}('${path}'): unsupported pattern segment '${seg}'. Use exact segments, ':param', or a trailing '/*'`,
      );
    }
  });
  const method: unknown =
    typeof target === 'object' && target !== null
      ? (target as { method?: unknown }).method
      : undefined;
  if (method !== undefined && !METHODS.includes(method as string)) {
    throw new Error(
      `${where}('${path}'): method must be one of ${METHODS.join(', ')}, got ${String(method)}`,
    );
  }
}

/**
 * Shape check at registration. A class's `use` is checked once it's instantiated,
 * since it may be an instance field (`use = (ctx, next) => ...`).
 * @internal
 */
export function checkItem(item: unknown, where: string): void {
  if (typeof item === 'function') return;
  if (typeof item === 'object' && item !== null && typeof (item as Middleware).use === 'function')
    return;
  throw new Error(`${where}(): expected a middleware class, instance or function`);
}

/** True for `class` syntax (not `classify(ctx) {}` or `classCtx => ...`). */
export function isClass(fn: Function): boolean {
  return /^class[\s{]/.test(Function.prototype.toString.call(fn));
}
