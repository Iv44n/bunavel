import type { RouteDefinition } from '../../interfaces/route-definition.interface';
import type { Context } from '../context';
import type { MiddlewareFunction } from './middleware.interface';

const HEADER_PASS: unique symbol = Symbol.for('bunavel:header-pass');
const ROUTES_COMPILED: unique symbol = Symbol.for('bunavel:routes-compiled');
/** Route metadata naming the app a 404, mount or static route belongs to. */
const ROUTE_APP: unique symbol = Symbol.for('bunavel:route-app');

/**
 * Metadata for the routes outside controllers (404s, mounts, static files), naming their app,
 * so middleware state kept per app (see onRoutesCompiled) can be found from `ctx.route`.
 * @internal
 */
export const appMetadata = (app: object): Map<unknown, unknown> => new Map([[ROUTE_APP, app]]);

/** The app a route outside controllers belongs to (see appMetadata). @internal */
export const routeApp = (metadata: ReadonlyMap<unknown, unknown>): object | undefined =>
  metadata.get(ROUTE_APP) as object | undefined;

/**
 * How a header-adding middleware (CORS, security headers) puts its headers on a response it
 * never saw: one an earlier app.use() middleware answered early or failed with (a CSRF 403, a
 * rate limit's 429). `ran` says whether the middleware ran for this request.
 * @internal
 */
export interface HeaderPass {
  ran(ctx: Context): boolean;
  apply(ctx: Context, res: Response): Response | Promise<Response>;
}

/** A route a middleware applies to: on every request (`always`) or only on some paths. */
export interface CoveredRoute {
  def: RouteDefinition;
  coverage: 'always' | 'maybe';
}

type Hooked = MiddlewareFunction & {
  [HEADER_PASS]?: HeaderPass;
  [ROUTES_COMPILED]?: (routes: readonly CoveredRoute[], app: object) => void;
};

/**
 * Declares `fn`'s header pass. The middleware still runs where it was registered (so user
 * logic it calls sees what earlier middleware set up), and the app's middleware chain applies
 * the pass to responses produced before it.
 * @internal
 */
export function markHeaderPass<T extends MiddlewareFunction>(fn: T, pass: HeaderPass): T {
  (fn as Hooked)[HEADER_PASS] = pass;

  return fn;
}

/** @internal */
export const headerPassOf = (fn: MiddlewareFunction): HeaderPass | undefined =>
  (fn as Hooked)[HEADER_PASS];

/**
 * Calls `hook` each time the routes compile (at boot, before the first request) with the
 * routes `fn` applies to and a key for the app (the same one routeApp() finds on its 404,
 * mount and static routes), so the middleware can check its per-route settings then and fail
 * the boot, and keep state per app.
 * @internal
 */
export function onRoutesCompiled<T extends MiddlewareFunction>(
  fn: T,
  hook: (routes: readonly CoveredRoute[], app: object) => void,
): T {
  (fn as Hooked)[ROUTES_COMPILED] = hook;

  return fn;
}

/** @internal */
export const routesCompiledHook = (
  fn: MiddlewareFunction,
): ((routes: readonly CoveredRoute[], app: object) => void) | undefined =>
  (fn as Hooked)[ROUTES_COMPILED];
