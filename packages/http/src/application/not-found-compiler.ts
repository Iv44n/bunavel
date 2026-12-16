import type { BunHandler } from '../http/compiler/compiler.types';
import type { Context, RouteInfo } from '../http/context';
import { appMetadata } from '../http/middleware/middleware-hooks';
import type { RouteShape } from '../http/middleware/route-matching';
import type { AllowLookup } from '../http/router/allowed-methods';
import type { StaticHandler } from '../http/static/serve-static';
import { notFound } from '../utils/not-found';
import { pathnameOf } from '../utils/pathname-of';
import type { ApplicationConfig } from './application-config';
import type { MiddlewareResolver } from './middleware-resolver';
import { contextMiss, plainMiss } from './route-miss';
import type { StaticHandlers } from './static-handlers';

type Responder = (ctx: Context) => Response | Promise<Response>;

/** What compileNotFound() reads from the FallbackCompiler. @internal */
export interface NotFoundDeps {
  config: ApplicationConfig;
  middleware: MiddlewareResolver;
  statics: StaticHandlers;
  /** The global filters' error handling for 404s and mounts. */
  handleError: (error: unknown, ctx: Context) => Response | Promise<Response>;
  /** Some global filter applies (else a miss needs no Context). */
  filtered: boolean;
  /** Runs a responder outside middleware: in a request scope when a global filter needs one. */
  run(ctx: Context, responder: Responder): Response | Promise<Response>;
  /** The methods each path answers: read per request, as it's set once the routes compile. */
  allowed: () => AllowLookup | undefined;
  withMiddleware(
    shape: RouteShape,
    info: RouteInfo,
    last: Responder,
    cloneBody: boolean,
  ): BunHandler | undefined;
  contextWithId(req: Request, server: Parameters<BunHandler>[1], info: RouteInfo): Context;
}

/** The compiled 404 handling. @internal */
export interface NotFoundParts {
  /** Serves unmatched requests. */
  route: BunHandler;
  /** Its last step: root-prefix static files, then the 405, OPTIONS answer or 404. */
  last: Responder;
  /** `route` when nothing wraps it: no middleware, root static files or filters. */
  plain: (req: Request) => Response;
}

/**
 * The 404 handler: app.use() middleware, plus module middleware whose path targets match
 * the request (e.g. a CORS middleware on '*' answers preflights for paths without an
 * OPTIONS route). Class targets never apply: no controller handled the request. The miss
 * itself is a 405 or 404 exception (see contextMiss and plainMiss), handled by the global filters as a
 * route's error would be.
 * @internal
 */
export function compileNotFound(deps: NotFoundDeps): NotFoundParts {
  const { config, middleware, statics, handleError } = deps;
  // A root-prefix useStaticAssets() serves files here, for GETs no route claims: inside the
  // 404's middleware, or before it for { middleware: false } directories (unless module
  // middleware aimed at the path covers the request: then inside, as without the option).
  const rootDefs = config.statics.filter((d) => d.key === undefined);
  const roots = rootDefs.map((d) => statics.get(d));
  // Only those registered before any default root directory go first: directories are
  // tried in order, and a later { middleware: false } one must not beat an earlier one
  // (whose middleware may refuse the request). `last` tries the rest, in order.
  const lead = rootDefs.findIndex((d) => d.middleware);
  const plainDirs = rootDefs
    .slice(0, lead === -1 ? rootDefs.length : lead)
    .map((d) => statics.get(d));

  const serveFrom = async (dirs: StaticHandler[], req: Request) => {
    for (const serve of dirs) {
      const res = await serve(req);

      if (res) return res;
    }

    return undefined;
  };

  const miss: Responder = (ctx) => contextMiss(ctx, deps.allowed(), handleError);
  // No filters to see it: the default responses, without a Context or an exception.
  const plain = (req: Request): Response => plainMiss(req, deps.allowed());

  const direct = roots.length === 0 && !deps.filtered;
  const last: Responder =
    roots.length === 0 ? miss : async (ctx) => (await serveFrom(roots, ctx.req)) ?? miss(ctx);
  const targeted = middleware.hasPathTargets;
  const servesPlain = (req: Request) =>
    (req.method === 'GET' || req.method === 'HEAD') &&
    !(targeted && middleware.matchesPath(req.method, pathnameOf(req.url), false));
  const plans = new Map<string, BunHandler>();

  const planFor = (method: string): BunHandler => {
    let plan = plans.get(method);

    if (!plan) {
      const info: RouteInfo = {
        controller: notFound,
        handler: 'notFound',
        method,
        path: '*',
        metadata: appMetadata(config),
        app: config.app,
      };
      const shape: RouteShape = { methods: [method], template: undefined, controller: undefined };

      plan =
        deps.withMiddleware(shape, info, last, false) ??
        (direct ? plain : (req, server) => deps.run(deps.contextWithId(req, server, info), last));
      plans.set(method, plan);
    }

    return plan;
  };

  const built = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map(planFor);
  let route: BunHandler;

  if (plainDirs.length > 0) {
    route = async (req, server) =>
      (servesPlain(req) && (await serveFrom(plainDirs, req))) || planFor(req.method)(req, server);
  } else if (built.every((h) => h === plain)) route = plain;
  else route = (req, server) => planFor(req.method)(req, server);

  return { route, last, plain };
}
