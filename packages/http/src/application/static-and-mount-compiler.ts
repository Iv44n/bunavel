import { observeHandler } from '../http/compiler/observe-route';
import type { BunHandler } from '../http/compiler/compiler.types';
import { Context, type RouteInfo } from '../http/context';
import type { HttpMethod } from '../http/interfaces/http-method.interface';
import type { Routes } from '../http/router/router';
import { serveStatic } from '../http/static/serve-static';
import type { StaticDef } from '../http/static/static.interface';
import { uncaught } from '../utils/uncaught';
import { appMetadata } from '../http/middleware/middleware-hooks';
import type { MountDef } from './application.types';
import type { ApplicationConfig } from './application-config';
import { contextWithId, type FallbackCompiler } from './fallback-compiler';
import type { RouteRegistry } from './route-registry';
import type { StaticHandlers } from './static-handlers';

/** Routes for useStaticAssets() directories and mounted fetch handlers (app.mount(), @Mount()). */
export class StaticAndMountCompiler {
  constructor(
    private readonly config: ApplicationConfig,
    private readonly registry: RouteRegistry,
    private readonly fallback: FallbackCompiler,
    private readonly statics: StaticHandlers,
  ) {}

  /**
   * A useStaticAssets() prefix: GET and HEAD under it, wrapped in the planned middleware
   * like any route (other methods and missing files get the normal 404 handling).
   */
  compileStatic(d: StaticDef, routes: Routes): void {
    if (d.key === undefined) {
      // Root files are served by the 404 handler, which a GET '/*' route or root mount
      // would never reach.
      const shadows = Object.entries(routes).filter(
        ([key, slot]) => /^\/\*\w*$/.test(key) && (slot.GET || slot.HEAD),
      );

      for (const [key, slot] of Object.entries(routes)) {
        if (/^\/:\w+$/.test(key) && (slot.GET || slot.HEAD)) {
          console.warn(
            `[bunavel] useStaticAssets('${d.dir}'): GET '${key}' answers every top-level path, so top-level files are never served`,
          );
        }
      }

      if (shadows.length > 0) {
        throw new Error(
          `useStaticAssets('${d.dir}'): a GET '/*' route (or a root mount) would shadow every file. ` +
            "Give the static files a prefix, e.g. { prefix: '/assets' }",
        );
      }

      this.registry.record(
        { method: 'GET', path: '/*', controller: 'static', handler: d.dir },
        { kind: 'static' },
      );

      return;
    }

    // A broader GET wildcard ('/api/*' over '/api/files') would never see misses under the
    // prefix: Bun prefers the longer static route.
    // Read once, outside the loop: a compiled build reads these fields through a lookup.
    const statics = this.config.statics;

    for (const [key, s] of Object.entries(routes)) {
      const base = key.replace(/\/\*\w*$/, '');
      // '/*' itself is fine (Bun prefers the longer '/assets/*'), as are other static dirs.
      const own = statics.some((o) => o.key === key);

      if (
        base !== key &&
        base !== '' &&
        !own &&
        (s.GET || s.HEAD) &&
        d.prefix.startsWith(`${base}/`)
      ) {
        throw new Error(
          `useStaticAssets('${d.dir}', { prefix: '${d.prefix}' }) sits under GET '${key}', which ` +
            'would stop receiving requests there; use a prefix outside it',
        );
      }
    }

    const slot = (routes[d.key] ??= {});

    // Only GET and HEAD are claimed: a POST route under the same prefix can coexist.
    if (slot.GET || slot.HEAD) {
      throw new Error(`useStaticAssets('${d.dir}'): GET '${d.key}' is already a route`);
    }

    const serve = this.statics.get(d);
    const info: RouteInfo = {
      controller: serveStatic,
      handler: 'static',
      method: 'GET',
      path: d.key,
      metadata: appMetadata(this.config),
      app: this.config.app,
    };

    // A miss falls back like any unmatched GET (root-prefix files, then the 404), with or
    // without middleware.
    // Read at request time, so compile order doesn't matter.
    const last = (ctx: Context): Response | Promise<Response> => {
      const out = serve(ctx.req);

      return out instanceof Promise
        ? out.then((res) => res ?? this.fallback.notFoundLast(ctx))
        : (out ?? this.fallback.notFoundLast(ctx));
    };

    const shape = { methods: ['GET', 'HEAD'], template: d.key, controller: undefined };

    const plain: BunHandler = (req, server) => {
      // A cached file is answered synchronously: no promise per request.
      const out = serve(req);

      return out instanceof Promise
        ? out.then((res) => res ?? this.fallback.notFoundRoute(req, server))
        : (out ?? this.fallback.notFoundRoute(req, server));
    };

    // { middleware: false }: the files skip catch-all middleware (a miss still gets the 404
    // handling); middleware aimed at their paths still runs.
    const handler: BunHandler = d.middleware
      ? (this.fallback.withMiddleware(shape, info, last, false) ?? plain)
      : this.fallback.withoutCatchAll(shape, info, last, plain);

    // Files served from JavaScript are observed like routes (an access line, a span, metrics);
    // files Bun serves natively never reach JavaScript.
    slot.GET = slot.HEAD = observeHandler(handler, this.config.instrumentation, d.key);
    this.registry.record(
      { method: 'GET', path: d.key, controller: 'static', handler: d.dir },
      { kind: 'static' },
    );
    // The bare prefix redirects to the directory, as a subdirectory does.
    const bare = (routes[d.prefix] ??= {});

    if (!bare.GET && !bare.HEAD) {
      const redirect = (ctx: Context) =>
        new Response(null, {
          status: 301,
          headers: { location: `${d.prefix}/${new URL(ctx.req.url, 'http://localhost').search}` },
        });
      const bareInfo: RouteInfo = { ...info, path: d.prefix };
      const bareShape = { ...shape, template: d.prefix };
      const plainRedirect: BunHandler = (req, server) =>
        redirect(contextWithId(req, server, bareInfo));

      // Observed like the files: the redirect gets an access line too.
      bare.GET = bare.HEAD = observeHandler(
        d.middleware
          ? (this.fallback.withMiddleware(bareShape, bareInfo, redirect, false) ?? plainRedirect)
          : this.fallback.withoutCatchAll(bareShape, bareInfo, redirect, plainRedirect),
        this.config.instrumentation,
        d.prefix,
      );
    }
  }

  compileMount(m: MountDef, routes: Routes): void {
    // Validate before normalizing: '' or '//' must not silently become a catch-all for every route.
    if (!m.path.startsWith('/') || /\/\/|[*:]/.test(m.path)) {
      throw new Error(
        `Invalid mount path '${m.path}' (by ${m.owner}): use a literal path like '/api/auth', or '/' to serve everything`,
      );
    }

    const base = m.path === '/' ? '' : m.path.replace(/\/$/, '');

    const run = (req: Request, server: Parameters<BunHandler>[1], ctx?: Context) => {
      try {
        const out = m.fetch(req, server, ctx);

        return out instanceof Promise ? out.catch(uncaught) : out;
      } catch (error) {
        return uncaught(error);
      }
    };

    const plain: BunHandler = (req, server) => run(req, server);
    const upgrade = m.upgrade;
    const controller = m.controller ?? m.fetch;
    // The mounted handler owns its own errors; middleware errors go through global filters.
    const methods: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
    const paths = m.exact
      ? base === ''
        ? ['/']
        : [base, `${base}/`]
      : base === ''
        ? ['/', '/*']
        : [base, `${base}/*`];
    // Read once, outside the loop: a compiled build reads these fields through a lookup.
    const fallback = this.fallback;

    for (const path of paths) {
      const slot = (routes[path] ??= {});

      for (const method of methods) {
        if (slot[method])
          throw new Error(
            `Duplicate route ${method} ${path} (mount by ${m.owner} conflicts with an existing route)`,
          );

        const info: RouteInfo = {
          controller,
          handler: 'fetch',
          method,
          path,
          metadata: appMetadata(this.config),
          app: this.config.app,
        };
        const handler =
          fallback.withMiddleware(
            { methods: [method], template: path, controller },
            info,
            (ctx) => run(ctx.req, ctx.server, ctx) as Response | Promise<Response>,
            true,
          ) ?? plain;
        // Upgrades skip middleware, as on gateways: there is no response for it to see.
        const observed =
          m.observe === false
            ? handler
            : observeHandler(handler, this.config.instrumentation, path);

        slot[method] =
          upgrade && method === 'GET'
            ? (req, server) =>
                req.headers.get('upgrade')?.toLowerCase() === 'websocket'
                  ? upgradeOrFail(upgrade, req, server)
                  : observed(req, server)
            : observed;
      }

      this.registry.record(
        { method: '*', path, controller: m.owner, handler: 'fetch' },
        { kind: 'mount', controller: m.controller },
      );
    }
  }
}

/** Runs a mount's upgrade(); a throw is answered like a mount's own error. */
function upgradeOrFail(
  upgrade: NonNullable<MountDef['upgrade']>,
  req: Request,
  server: Parameters<BunHandler>[1],
): ReturnType<BunHandler> {
  try {
    const out = upgrade(req, server);

    return out instanceof Promise ? out.catch(uncaught) : out;
  } catch (error) {
    return uncaught(error);
  }
}
