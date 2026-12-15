import type { Context, MiddlewareFunction, RouteDefinition } from 'bunavel';
import { errorResponse } from './error-page';

type Matcher = { pattern: RegExp; methods: string[] };

/** A route template ('/api/v1/chirps/:chirp') as a regular expression for one path. */
function compile(path: string): RegExp {
  const source = path
    .split('/')
    .map((segment) =>
      segment.startsWith(':')
        ? '[^/]+'
        : segment === '*'
          ? '.*'
          : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    )
    .join('/');

  return new RegExp(`^${source}/?$`);
}

function matchers(routes: readonly RouteDefinition[]): Matcher[] {
  const byPath = new Map<string, Set<string>>();

  for (const route of routes) {
    if (route.method === '*') continue;

    let methods = byPath.get(route.path);

    if (!methods) byPath.set(route.path, (methods = new Set()));

    methods.add(route.method);

    // GET routes answer HEAD too.
    if (route.method === 'GET') methods.add('HEAD');
  }

  return [...byPath].map(([path, methods]) => ({ pattern: compile(path), methods: [...methods] }));
}

/**
 * The answer for requests no route handles: 405 with `Allow` when the path has routes for other
 * methods (a plain OPTIONS gets 200 and `Allow`), else 404. Both negotiate JSON or the HTML error
 * page from `Accept`. The headers other middleware put on the default 404 (request id, security
 * headers, CORS) are kept.
 *
 * `routes` is read on the first unmatched request, once the app has compiled its routes.
 */
export function fallback(routes: () => readonly RouteDefinition[]): MiddlewareFunction {
  let table: Matcher[] | undefined;

  const answer = (ctx: Context, res: Response): Response => {
    if (ctx.route.handler !== 'notFound' || res.status !== 404) return res;

    table ??= matchers(routes());

    const path = new URL(ctx.req.url).pathname;
    const allowed = table.find((m) => m.pattern.test(path))?.methods;
    const headers = new Headers(res.headers);

    headers.delete('content-type');
    headers.delete('content-length');

    if (allowed && !allowed.includes(ctx.req.method)) {
      headers.set('allow', allowed.join(','));

      // A plain OPTIONS (not a CORS preflight, which apiCors answers) lists the methods.
      if (ctx.req.method === 'OPTIONS') return new Response(null, { status: 200, headers });

      return errorResponse(ctx.req, false, 405, 'Method Not Allowed', headers);
    }

    return errorResponse(ctx.req, false, 404, 'Not Found', headers);
  };

  const middleware: MiddlewareFunction = (ctx, next) => {
    const res = next();

    return res instanceof Promise ? res.then((r) => answer(ctx, r)) : answer(ctx, res);
  };

  Object.defineProperty(middleware, 'name', { value: 'fallback' });

  return middleware;
}
