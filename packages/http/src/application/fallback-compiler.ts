import type { ModuleRef } from '@bunavel/core';
import { currentObservedCall } from '@bunavel/core/internal';
import type { BunRequest, Server } from 'bun';
import type { BunHandler } from '../http/compiler/compiler.types';
import { createErrorHandler } from '../http/compiler/error-handler';
import { composeMiddleware } from '../http/compiler/middleware-chain';
import { observeHandler } from '../http/compiler/observe-route';
import { withScope } from '../http/compiler/request-scope';
import { Context, type RouteInfo } from '../http/context';
import type { ErrorMapper } from '../http/error-mapping/error-mapper.interface';
import type { ExceptionFilter } from '../http/interfaces/exception-filter.interface';
import type { MiddlewareFunction } from '../http/middleware/middleware.interface';
import type { RouteShape } from '../http/middleware/route-matching';
import { bindFilter, isScoped } from '../http/scope';
import type { StaticHandler } from '../http/static/serve-static';
import type { StaticHandlers } from './static-handlers';
import { notFound } from '../utils/not-found';
import { withCookies } from '../utils/with-cookies';
import { pathnameOf } from '../utils/pathname-of';
import { withRouteFields } from '../utils/with-route-fields';
import { appMetadata } from '../http/middleware/middleware-hooks';
import type { ApplicationConfig } from './application-config';
import type { MiddlewareResolver } from './middleware-resolver';

/**
 * Handling for requests no compiled route answers (the 404), and the middleware chains of
 * handlers outside controllers (mounts, static files). Compiled handlers read notFoundRoute
 * and notFoundLast from here when a request comes in, never a copy taken while compiling.
 */
export class FallbackCompiler {
  /** Serves unmatched requests; wraps app.use() and catch-all module middleware when there is any. */
  notFoundRoute: BunHandler = notFound;
  /** The 404 handler's last step: root-prefix static files, then the JSON 404. */
  notFoundLast: (ctx: Context) => Response | Promise<Response> = notFound;
  /**
   * notFoundRoute, observed (an access line, a span, metrics): for 404s answered from inside
   * a route's own handler, outside its observation (a middleware selector's mismatch, an
   * HTML reservation's miss). Reads notFoundRoute at request time.
   */
  readonly observedNotFound: BunHandler = (req, server) => this.observedFallback(req, server);
  private observedFallback: BunHandler = (req, server) => {
    this.observedFallback = observeHandler(
      (r, s) => this.notFoundRoute(r, s),
      this.config.instrumentation,
      '*',
    );

    return this.observedFallback(req, server);
  };
  /**
   * Answers an error thrown outside any route (a custom version extractor's) as a route's
   * would be: through app.use() and path-matched module middleware, the global filters
   * (unhandled ones are logged and answered 500), observed like the 404.
   */
  readonly observedFailure = (
    req: Request,
    server: Server<unknown>,
    error: unknown,
  ): Response | Promise<Response> => {
    this.failures.set(req, error);
    this.failureRoute ??= observeHandler(
      (r, s) => this.compileFailure(r.method)(r, s),
      this.config.instrumentation,
      '*',
    );

    return this.failureRoute(req as BunRequest, server) as Response | Promise<Response>;
  };
  private readonly failures = new WeakMap<Request, unknown>();
  private failureRoute: BunHandler | undefined;
  private readonly failurePlans = new Map<string, BunHandler>();
  private fallbackErrors: ReturnType<typeof createErrorHandler> | undefined;
  /** Resolved at compile time from mapErrors() and the defaults. */
  private mappers: ErrorMapper[] = [];
  /** Some global filter is request-scoped, so 404/mount middleware chains need a scope. */
  private fallbackScoped = false;

  constructor(
    private readonly root: ModuleRef,
    private readonly config: ApplicationConfig,
    private readonly middleware: MiddlewareResolver,
    private readonly statics: StaticHandlers,
  ) {}

  /** Start a compile: the global filters are bound again, on first use. */
  reset(): void {
    this.fallbackErrors = undefined;
    this.failurePlans.clear();
  }

  /** observedFailure's chain for one method, built on first use. */
  private compileFailure(method: string): BunHandler {
    let plan = this.failurePlans.get(method);

    if (plan) return plan;

    const info: RouteInfo = {
      controller: notFound,
      handler: 'version',
      method,
      path: '*',
      metadata: appMetadata(this.config),
      app: this.config.app,
    };
    const handleError = this.fallbackErrorHandler();
    // The error becomes a response where a handler's would: inside the middleware.
    const last = (ctx: Context) => handleError(this.failures.get(ctx.req), ctx);
    const shape: RouteShape = { methods: [method], template: undefined, controller: undefined };

    plan =
      this.withMiddleware(shape, info, last, false) ??
      ((req, server) => last(contextWithId(req, server, info)));
    this.failurePlans.set(method, plan);

    return plan;
  }

  /** Compiles the 404 handler with this compile's error mappers. */
  compile(mappers: ErrorMapper[]): void {
    this.mappers = mappers;
    this.notFoundRoute = this.compileNotFound();
  }

  /** A handler for mounts and 404s (no compiled route): last, wrapped in the planned middleware. */
  withMiddleware(
    shape: RouteShape,
    info: RouteInfo,
    last: (ctx: Context) => Response | Promise<Response>,
    cloneBody: boolean,
  ): BunHandler | undefined {
    const { plan, scoped: middlewareScoped } = this.middleware.resolve(shape);

    if (Array.isArray(plan) && plan.length === 0) return undefined;

    const handleError = this.fallbackErrorHandler();
    const scoped = middlewareScoped || this.fallbackScoped;

    const context = (req: BunRequest, server: Server<unknown>) => {
      const ctx = new Context(req, server, info);

      ctx._cloneBody = cloneBody;
      // 404s, static files and mounts: the id the logger gave the request, as routes have it.
      ctx.requestId = currentObservedCall()?.requestId;

      return ctx;
    };

    type Responder = (ctx: Context) => Response | Promise<Response>;

    // Chains that may reach request-scoped middleware or filters run inside a scope.
    const compose = (fns: MiddlewareFunction[]): Responder => {
      const chain = composeMiddleware(fns, last, handleError);

      return scoped ? (ctx) => withScope(ctx, chain, this.config.held) : chain;
    };

    if (Array.isArray(plan)) {
      const chain = compose(plan);

      return (req, server) => chain(context(req, server));
    }

    const chains = new WeakMap<
      MiddlewareFunction[],
      (ctx: Context) => Response | Promise<Response>
    >();

    return (req, server) => {
      const fns = plan(req);

      if (fns === null) return this.notFoundRoute(req, server) as Response | Promise<Response>;

      const ctx = context(req, server);

      if (fns.length === 0) return last(ctx);

      let chain = chains.get(fns);

      if (!chain) chains.set(fns, (chain = compose(fns)));

      return chain(ctx);
    };
  }

  /**
   * A `{ middleware: false }` static handler: `plain` (no middleware), except for requests
   * that module middleware aimed at specific paths covers (auth on '/static/private/*'),
   * which get the whole chain, as without the option.
   */
  withoutCatchAll(
    shape: RouteShape,
    info: RouteInfo,
    last: (ctx: Context) => Response | Promise<Response>,
    plain: BunHandler,
  ): BunHandler {
    const full = this.middleware.hasPathTargets
      ? this.withMiddleware(shape, info, last, false)
      : undefined;

    if (!full) return plain;

    return (req, server) =>
      this.middleware.matchesPath(req.method, pathnameOf(req.url), false)
        ? full(req, server)
        : plain(req, server);
  }

  /**
   * The 404 handler: app.use() middleware, plus module middleware whose path targets match
   * the request (e.g. a CORS middleware on '*' answers preflights for paths without an
   * OPTIONS route). Class targets never apply: no controller handled the request.
   */
  private compileNotFound(): BunHandler {
    // A root-prefix useStaticAssets() serves files here, for GETs no route claims: inside the
    // 404's middleware, or before it for { middleware: false } directories (unless module
    // middleware aimed at the path covers the request: then inside, as without the option).
    const rootDefs = this.config.statics.filter((d) => d.key === undefined);
    const roots = rootDefs.map((d) => this.statics.get(d));
    // Only those registered before any default root directory go first: directories are
    // tried in order, and a later { middleware: false } one must not beat an earlier one
    // (whose middleware may refuse the request). `last` tries the rest, in order.
    const lead = rootDefs.findIndex((d) => d.middleware);
    const plain = rootDefs
      .slice(0, lead === -1 ? rootDefs.length : lead)
      .map((d) => this.statics.get(d));

    const serveFrom = async (dirs: StaticHandler[], req: Request) => {
      for (const serve of dirs) {
        const res = await serve(req);

        if (res) return res;
      }

      return undefined;
    };

    const last: (ctx: Context) => Response | Promise<Response> =
      roots.length === 0
        ? notFound
        : async (ctx) => (await serveFrom(roots, ctx.req)) ?? notFound();

    // A prefix directory's miss (inside its own middleware) tries every root directory.
    this.notFoundLast = last;
    const targeted = this.middleware.hasPathTargets;
    const servesPlain = (req: Request) =>
      (req.method === 'GET' || req.method === 'HEAD') &&
      !(targeted && this.middleware.matchesPath(req.method, pathnameOf(req.url), false));
    const plans = new Map<string, BunHandler>();

    const planFor = (method: string): BunHandler => {
      let plan = plans.get(method);

      if (!plan) {
        const info: RouteInfo = {
          controller: notFound,
          handler: 'notFound',
          method,
          path: '*',
          metadata: appMetadata(this.config),
          app: this.config.app,
        };
        const shape: RouteShape = { methods: [method], template: undefined, controller: undefined };

        plan =
          this.withMiddleware(shape, info, last, false) ??
          (last === notFound ? notFound : (req, server) => last(contextWithId(req, server, info)));
        plans.set(method, plan);
      }

      return plan;
    };

    const built = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map(planFor);

    if (plain.length > 0) {
      return async (req, server) =>
        (servesPlain(req) && (await serveFrom(plain, req))) || planFor(req.method)(req, server);
    }

    if (built.every((h) => h === notFound)) return notFound;

    return (req, server) => planFor(req.method)(req, server);
  }

  /**
   * Error handling for middleware on 404s and mounts, which belong to no controller module:
   * global filters resolved in the root module, once per compile. A filter that can't be
   * resolved there (it needs a provider root can't see) is skipped for these chains with a
   * warning, rather than failing boot.
   */
  private fallbackErrorHandler(): ReturnType<typeof createErrorHandler> {
    if (this.fallbackErrors) return this.fallbackErrors;

    const filters: ExceptionFilter[] = [];

    for (const f of this.config.globalFilters) {
      try {
        filters.push(bindFilter(this.root, f));
      } catch (error) {
        const name = typeof f === 'function' ? f.name : (f.constructor?.name ?? 'filter');

        console.warn(
          `[bunavel] Global filter ${name} can't be resolved from the root module (${(error as Error).message}); ` +
            'errors from middleware on 404s and mounts skip it',
        );
      }
    }

    this.fallbackScoped = filters.some(isScoped);

    return (this.fallbackErrors = createErrorHandler(
      filters,
      this.config.onUnhandled,
      this.mappers,
    ));
  }

  /**
   * Bun.serve's fetch fallback gets a plain Request: no params, no cookies, and cookie
   * changes aren't applied (that's routes-only). Add both so 404 middleware behaves like a route.
   */
  notFoundFetch(): (req: Request, server: Server<unknown>) => Response | Promise<Response> {
    if (this.notFoundRoute === notFound) return notFound;

    const route = this.notFoundRoute;

    return (req, server) => {
      const cookies = withRouteFields(req, {});
      const out = route(req as BunRequest, server) as Response | Promise<Response>;

      return out instanceof Promise
        ? out.then((r) => withCookies(r, cookies))
        : withCookies(out, cookies);
    };
  }
}

/** A Context for a handler outside a route, with the request id the logger gave the request. */
export function contextWithId(
  req: Request,
  server: Server<unknown> | undefined,
  info: RouteInfo,
): Context {
  const ctx = new Context(req as BunRequest, server as Server<unknown>, info);

  ctx.requestId = currentObservedCall()?.requestId;

  return ctx;
}
