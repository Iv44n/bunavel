import type { Class } from '@bunavel/core';
import type { Context } from '../context';
import type { HttpMethod } from '../interfaces/http-method.interface';

/** Runs the rest of the chain and resolves to the final response (errors already turned into responses). */
export type Next = () => Response | Promise<Response>;

/**
 * Class middleware, resolved through DI in the module that applies it. Return a Response to
 * answer early, or call `next()` and return (or adjust) its response:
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
 * - `{ path, method, version }`: a pattern limited to one method and/or one API version
 *
 * Patterns describe request paths, as in Express: `'/files/private/*'` applies to those
 * requests even on a route defined as `'/files/:bucket/:key'` (checked per request there).
 * A pattern also matches under the global prefix and the URI version segment: `'/cats'`
 * covers `/api/cats` and `/api/v2/cats` as well as an unprefixed `/cats`.
 */
export type RouteTarget = string | Class | { path: string; method?: HttpMethod; version?: string };

/** @internal One apply(...).forRoutes(...) call. */
export interface MiddlewareGroup {
  items: MiddlewareItem[];
  include: RouteTarget[];
  exclude: RouteTarget[];
}
