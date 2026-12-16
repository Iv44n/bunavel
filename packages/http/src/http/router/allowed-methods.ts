import type { BunHandler } from '../compiler/compiler.types';
import { parse, Router, type Routes, type Segment, STATIC, WILDCARD } from './router';

/** The methods routes answer on one path. @internal */
export interface AllowedMethods {
  /** The methods some route answers there (HEAD included with GET). */
  routed: ReadonlySet<string>;
  /** The `Allow` header: `routed`, plus OPTIONS. */
  allow: string;
}

/**
 * The methods routes answer on a path, or undefined when no route matches it with any method.
 * @internal
 */
export type AllowLookup = (pathname: string) => AllowedMethods | undefined;

/** The order methods are listed in; others follow, alphabetically. */
const ORDER = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

const rank = (m: string) => {
  const i = ORDER.indexOf(m);

  return i === -1 ? ORDER.length : i;
};

/**
 * `Allow` as listed for a path: every method some matching route answers, HEAD with GET (Bun
 * answers HEAD with the GET route), and OPTIONS (the 404 handling answers it on a known path).
 */
function format(methods: Set<string>): AllowedMethods {
  if (methods.has('GET')) methods.add('HEAD');

  const listed = new Set(methods).add('OPTIONS');
  const allow = [...listed].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).join(', ');

  return { routed: methods, allow };
}

/** Whether `parts` (a pathname split on '/', minus the first) fits `segments`; no params. */
function fits(segments: Segment[], parts: string[]): boolean {
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;

    // `*` must be last and consumes the rest, which needs at least one (possibly empty) segment.
    if (seg.kind === WILDCARD) return i === segments.length - 1 && parts.length > i;

    const part = parts[i];

    if (part === undefined) return false;

    if (seg.kind === STATIC ? part !== seg.value : part === '') return false;
  }

  return parts.length === segments.length;
}

/** HTML pages, which add GET and HEAD where Bun routes the GET to them. @internal */
export interface HtmlPaths {
  /** Each page's route key ('/', '/app/*'). */
  pages: readonly string[];
  /** Keys a wildcard page leaves to the 404 (its excludes, controller prefixes under it). */
  reserved: readonly string[];
}

/** Markers for htmlRouter()'s routes (never called). */
const PAGE: BunHandler = () => undefined;
const RESERVED: BunHandler = () => undefined;

/**
 * Builds the `Allow` lookup for a route table, once per compile. A request method no route
 * answers falls through to the 404 handling, which asks this for the methods that would match.
 * Routes match per method, as Bun matches them, so the methods of every route matching the path
 * count (`GET /users/me` and `DELETE /users/:id` both apply to `/users/me`). A path's methods are
 * worked out on its first miss: literal paths are cached then, others are matched against the
 * `:param` and `*` routes per miss.
 * @internal
 */
export function allowedMethods(routes: Record<string, object>, html?: HtmlPaths): AllowLookup {
  const dynamic: { segments: Segment[]; methods: string[] }[] = [];
  const literal = new Map<string, string[]>();

  for (const [path, slot] of Object.entries(routes)) {
    const methods = Object.keys(slot).filter((m) => (slot as Record<string, unknown>)[m]);

    if (methods.length === 0) continue;

    if (/[:*]/.test(path)) dynamic.push({ segments: parse(path), methods });
    else literal.set(path, methods);
  }

  // A GET under a reservation goes to the routes the page would have hidden, not the page.
  const pages = html && html.pages.length > 0 ? htmlRouter(html) : undefined;

  const methodsOf = (pathname: string): AllowedMethods | undefined => {
    // Allocated on the first method found: most misses on unknown paths find none.
    const own = literal.get(pathname);
    let all = own ? new Set(own) : undefined;

    if (dynamic.length > 0) {
      const parts = pathname.split('/').slice(1);

      for (const d of dynamic) {
        if (!fits(d.segments, parts)) continue;

        all ??= new Set();

        for (const m of d.methods) all.add(m);
      }
    }

    if (pages?.match('GET', pathname)?.handler === PAGE) (all ??= new Set()).add('GET');

    return all ? format(all) : undefined;
  };

  // Literal paths: worked out on their first miss, then cached (one entry per route path).
  const known = new Map<string, AllowedMethods | undefined>();

  return (pathname) => {
    if (!literal.has(pathname)) return methodsOf(pathname);

    let hit = known.get(pathname);

    if (hit === undefined && !known.has(pathname)) known.set(pathname, (hit = methodsOf(pathname)));

    return hit;
  };
}

/** The pages and reservations as Bun ranks them for a GET. */
function htmlRouter(html: HtmlPaths): Router {
  const table: Routes = {};

  for (const key of html.reserved) table[key] = { GET: RESERVED };

  for (const key of html.pages) table[key] = { GET: PAGE };

  return new Router(table);
}
