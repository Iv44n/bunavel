import type { Class, ModuleRef } from '@bunavel/core';
import type { Container } from '@bunavel/core/internal';
import type { MiddlewareSelector } from '../http/compiler/compiler.types';
import { getControllerPrefix } from '../http/decorators/controller.decorator';
import { isMount } from '../http/decorators/mount.decorator';
import {
  type ConfiguresMiddleware,
  MiddlewareConsumer,
} from '../http/middleware/middleware-consumer';
import type { MiddlewareFunction, RouteTarget } from '../http/middleware/middleware.interface';
import {
  decide,
  fitsTemplate,
  hasAmbiguousSegments,
  isCatchAll,
  pathOf,
  requestMatches,
  type RouteShape,
  versionOf,
} from '../http/middleware/route-matching';
import { groupCoverage, headerPassGuard, shapeOf } from '../http/middleware/header-passes';
import {
  type CoveredRoute,
  headerPassOf,
  type HeaderPass,
  routesCompiledHook,
} from '../http/middleware/middleware-hooks';
import { nativeStaticEffect } from '../http/middleware/native-static';
import { toMiddlewareFunction } from '../http/middleware/to-middleware-function';
import { decodeParam } from '../http/router/decode-param';
import { isScoped } from '../http/scope';
import { pathnameOf } from '../utils/pathname-of';
import type { RouteDefinition } from '../interfaces/route-definition.interface';
import type { ApplicationConfig } from './application-config';
import type { MiddlewarePlan, ResolvedGroup } from './application.types';

/** Decides which middleware runs on each route. */
export class MiddlewareResolver {
  /** Resolved at compile time: app.use() middleware, then every module's configure() groups. */
  private middleware: MiddlewarePlan = { global: [], groups: [], pathTargeted: false };
  /** app.use() middleware that must run on static files (see NativeStaticEffect). */
  private globalOnFiles: MiddlewareFunction[] = [];
  /** The headers app.use() middleware adds to natively served files instead of running. */
  nativeHeaders: Readonly<Record<string, string>> = {};
  /** A path target and its forms under the global prefix and URI versions (see RoutePaths). */
  variants: (target: RouteTarget, module: Class) => RouteTarget[] = (t) => [t];

  constructor(
    private readonly container: Container,
    private readonly root: ModuleRef,
    private readonly config: ApplicationConfig,
  ) {}

  /** Module middleware groups of the last collect(), with the targets that matched a route. */
  get groups(): readonly ResolvedGroup[] {
    return this.middleware.groups;
  }

  /** Re-resolves the middleware for a new compile (a failed collect keeps the last plan). */
  collect(): void {
    this.middleware = this.collectMiddleware();
    const headers: Record<string, string> = {};

    this.globalOnFiles = this.middleware.global.filter((fn) => {
      const effect = nativeStaticEffect(fn);

      if (effect) Object.assign(headers, effect.headers);

      return effect === undefined;
    });
    this.nativeHeaders = headers;
  }

  /**
   * Resolve app.use() middleware and call each module's configure(consumer). Module order:
   * global modules, then by import depth from the root (root first), so app-level
   * middleware (auth, request context) runs before feature modules' middleware.
   */
  private collectMiddleware(): MiddlewarePlan {
    const global = this.config.globalMiddleware.map((m) => toMiddlewareFunction(m, this.root));
    // A header-adding middleware after another one: a guard in front applies its headers to
    // what the earlier ones answer or throw (see HeaderPass). The order itself is kept.
    const passes = global
      .slice(1)
      .map(headerPassOf)
      .filter((p): p is HeaderPass => p !== undefined);

    if (passes.length > 0) global.unshift(headerPassGuard(passes));

    const groups: ResolvedGroup[] = [];

    // Module classes were constructed in boot() (dependency order); configure root-first.
    for (const mod of this.modulesRootFirst()) {
      const instance = mod.instantiate(mod.type) as Partial<ConfiguresMiddleware>;

      if (typeof instance.configure !== 'function') continue;

      const consumer = new MiddlewareConsumer();
      const result: unknown = instance.configure(consumer);

      if (result instanceof Promise) {
        throw new Error(
          `${mod.name}.configure() must be synchronous (it runs while routes compile)`,
        );
      }

      for (const g of consumer.groups) {
        for (const t of g.include) {
          if (
            typeof t === 'function' &&
            getControllerPrefix(t as Class) === undefined &&
            !isMount(t)
          ) {
            throw new Error(
              `${mod.name}.configure(): forRoutes(${t.name}) is not a @Controller() or @Mount() class`,
            );
          }
        }

        // Path patterns also cover the global prefix, URI versions and this module's
        // RouterModule path (see targetVariants). Each expanded include remembers which
        // written target it came from, by position, for the no-match warning.
        const include: RouteTarget[] = [];
        const includeSource: number[] = [];

        g.include.forEach((t, k) => {
          for (const v of this.variants(t, mod.type)) {
            include.push(v);
            includeSource.push(k);
          }
        });
        groups.push({
          items: g.items,
          include,
          exclude: g.exclude.flatMap((t) => this.variants(t, mod.type)),
          written: g.include,
          includeSource,
          fns: g.items.map((m) => toMiddlewareFunction(m, mod)),
          module: mod.name,
          hits: new Set(),
        });
      }
    }

    const pathTargeted = groups.some((g) =>
      [...g.include, ...g.exclude].some((t) => typeof t !== 'function' && !isCatchAll(pathOf(t))),
    );

    return { global, groups, pathTargeted };
  }

  private modulesRootFirst(): ModuleRef[] {
    const depth = new Map<ModuleRef, number>([[this.root, 0]]);
    const queue = [this.root];

    for (let i = 0; i < queue.length; i++) {
      const mod = queue[i]!;

      for (const imported of mod.imports) {
        if (depth.has(imported)) continue;

        depth.set(imported, depth.get(mod)! + 1);
        queue.push(imported);
      }
    }

    const rank = (m: ModuleRef) => (m.global ? -1 : (depth.get(m) ?? Number.MAX_SAFE_INTEGER));

    // Array.prototype.sort is stable: ties keep container (dependency) order.
    return [...this.container.modules].sort((a, b) => rank(a) - rank(b));
  }

  /**
   * Tells middleware that asked (onRoutesCompiled) about the compiled routes each applies to:
   * app.use() middleware to every route, module middleware to those its targets cover.
   */
  routesCompiled(defs: readonly RouteDefinition[]): void {
    const hooked = new Map<MiddlewareFunction, Map<RouteDefinition, CoveredRoute>>();

    const cover = (fn: MiddlewareFunction, def: RouteDefinition, coverage: 'always' | 'maybe') => {
      if (!routesCompiledHook(fn)) return;

      let routes = hooked.get(fn);

      if (!routes) hooked.set(fn, (routes = new Map()));

      if (routes.get(def)?.coverage !== 'always') routes.set(def, { def, coverage });
    };

    for (const def of defs) {
      for (const fn of this.middleware.global) cover(fn, def, 'always');

      const shape = shapeOf(def);

      for (const g of this.middleware.groups) {
        const c = groupCoverage(g, shape);

        if (c !== 'never') for (const fn of g.fns) cover(fn, def, c);
      }
    }

    const all = new Set([
      ...this.middleware.global,
      ...this.middleware.groups.flatMap((g) => g.fns),
    ]);

    for (const fn of all)
      routesCompiledHook(fn)?.([...(hooked.get(fn)?.values() ?? [])], this.config);
  }

  /** Some app.use() middleware runs on every request, static files included. */
  get hasGlobal(): boolean {
    return this.globalOnFiles.length > 0;
  }

  /** Some module middleware is aimed at specific paths (not only classes or catch-alls). */
  get hasPathTargets(): boolean {
    return this.middleware.groups.some((g) =>
      g.include.some((t) => typeof t !== 'function' && !isCatchAll(pathOf(t))),
    );
  }

  /**
   * Whether middleware runs on a `method` request for `path` with no route of its own (a
   * static file): `all` of it, or only module middleware aimed at specific paths, which
   * `{ middleware: false }` still honours. Excludes apply; class targets never match.
   */
  matchesPath(method: string, path: string, all: boolean): boolean {
    if (all && this.globalOnFiles.length > 0) return true;

    return this.middleware.groups.some(
      (g) =>
        g.include.some(
          (t) =>
            typeof t !== 'function' &&
            // A version-limited target never covers a request without a route (no version).
            versionOf(t) === undefined &&
            (all || !isCatchAll(pathOf(t))) &&
            requestMatches(t, method, path, 'include'),
        ) &&
        !g.exclude.some(
          (t) =>
            typeof t !== 'function' &&
            versionOf(t) === undefined &&
            requestMatches(t, method, path, 'exclude'),
        ),
    );
  }

  /**
   * The middleware for one route: app.use() first, then each module group that applies, in
   * module order. Decided at boot when every target is (see decide()); otherwise a selector
   * that checks the path-dependent targets per request, caching one array per selection.
   */
  resolve(shape: RouteShape): {
    plan: MiddlewareFunction[] | MiddlewareSelector;
    /** Some middleware that may run here is request-scoped. */
    scoped: boolean;
  } {
    type Entry = {
      fns: MiddlewareFunction[];
      include: RouteTarget[] | null;
      exclude: RouteTarget[];
    };
    const entries: Entry[] = [];

    if (this.middleware.global.length > 0) {
      entries.push({ fns: this.middleware.global, include: null, exclude: [] });
    }

    for (const g of this.middleware.groups) {
      const include = g.include.map((t) => [t, decide(t, shape)] as const);
      // Hits: real route definitions, plus targets that always apply to 404s (CORS on '*').
      // (A root-prefix static directory may serve any path, so 'maybe' counts there too.)
      const anyPath =
        shape.template !== undefined || this.config.statics.some((s) => s.key === undefined);

      for (const [t, d] of include) {
        if (anyPath ? d !== 'never' : d === 'always') g.hits.add(t);
      }

      if (include.every(([, d]) => d === 'never')) continue;

      const exclude = g.exclude.map((t) => [t, decide(t, shape)] as const);

      if (exclude.some(([, d]) => d === 'always')) continue;

      entries.push({
        fns: g.fns,
        include: include.some(([, d]) => d === 'always')
          ? null
          : include.filter(([, d]) => d === 'maybe').map(([t]) => t),
        exclude: exclude.filter(([, d]) => d === 'maybe').map(([t]) => t),
      });
    }

    const scoped = entries.some((e) => e.fns.some(isScoped));
    const fixed = entries.every((e) => e.include === null && e.exclude.length === 0)
      ? entries.flatMap((e) => e.fns)
      : undefined;
    const template = shape.template;
    // Once any middleware is path-targeted, every param/wildcard route checks that the request
    // path is unambiguous, however its own middleware was decided: Bun routes on the raw path
    // ('/public/../admin/x' → '/public/*') but hands over a normalized req.url.
    const strict = template !== undefined && /[:*]/.test(template) && this.middleware.pathTargeted;

    if (fixed && !strict) return { plan: fixed, scoped };

    const byMask = new Map<string, MiddlewareFunction[]>();

    const plan: MiddlewareSelector = (req) => {
      if (template !== undefined) {
        const path = pathnameOf(req.url);

        // With a missing or unparseable Host, Bun leaves '..' unresolved in req.url: refuse.
        if (hasAmbiguousSegments(path)) return null;

        if (!fitsTemplate(template, path, req.params, decodeParam)) return null;
      }

      if (fixed) return fixed;

      const path = pathnameOf(req.url);
      let mask = '';

      for (const e of entries) {
        const on =
          (e.include === null ||
            e.include.some((t) => requestMatches(t, req.method, path, 'include'))) &&
          !e.exclude.some((t) => requestMatches(t, req.method, path, 'exclude'));

        mask += on ? '1' : '0';
      }

      let fns = byMask.get(mask);

      if (!fns)
        byMask.set(mask, (fns = entries.filter((_, k) => mask[k] === '1').flatMap((e) => e.fns)));

      return fns;
    };

    return { plan, scoped };
  }
}
