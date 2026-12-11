import type { Class, ModuleRef } from '@bunavel/core';
import type { Container } from '@bunavel/core/internal';
import { getControllerPrefix } from '../http/decorators/controller.decorator';
import { getRoutes } from '../http/decorators/route.decorators';
import type { HttpMethod } from '../http/interfaces/http-method.interface';
import { isCatchAll, pathOf } from '../http/middleware/route-matching';
import type { RouteTarget } from '../http/middleware/middleware.interface';
import type { RouteTree } from '../http/routing/interfaces/route-tree.interface';
import { RouterModule } from '../http/routing/router.module';
import { ROUTE_TREE } from '../http/routing/routing.constants';
import { flattenRouteTree } from '../http/routing/utils/flatten-route-tree';
import { isExcluded } from '../http/routing/utils/global-prefix';
import { routeVersions, uriSegment } from '../http/routing/utils/route-versions';
import { joinPath } from '../utils/join-path';
import type { ApplicationConfig } from './application-config';

/** Where one controller route is served. */
export interface RoutePath {
  /** The full path: global prefix, version segment, module path, controller prefix, route path. */
  path: string;
  /** The same without the route's own path: what the controller's routes share. */
  base: string;
  /** The version it answers; undefined for unversioned and VERSION_NEUTRAL routes. */
  version: string | undefined;
  /** Global prefix and URI version segment ('/api/v2'), when the route has a segment. */
  versionBase: string | undefined;
}

/**
 * Turns the global prefix, versioning and RouterModule paths into concrete route paths,
 * once per compile: every URI version becomes a path of its own in Bun's route table.
 */
export class RoutePaths {
  private modulePaths = new Map<Class, string>();
  /** Every URI version segment some route uses ('v1', 'v2'), for middleware patterns. */
  private uriSegments: string[] = [];

  constructor(
    private readonly container: Container,
    private readonly config: ApplicationConfig,
  ) {}

  /** Reads RouterModule trees and the versions routes use. Runs first in each compile. */
  prepare(): void {
    const trees: Array<readonly RouteTree[]> = [];

    for (const mod of this.container.modules) {
      if (mod.type !== RouterModule) continue;

      if (!mod.records.has(ROUTE_TREE))
        throw new Error(
          'RouterModule must be imported as RouterModule.register([...routes]), not as the bare class',
        );

      trees.push(mod.get(ROUTE_TREE) as readonly RouteTree[]);
    }

    this.modulePaths = flattenRouteTree(trees);
    const inApp = new Set(this.container.modules.map((m) => m.type));

    for (const type of this.modulePaths.keys()) {
      if (!inApp.has(type))
        throw new Error(
          `RouterModule: ${type.name} is in the route tree but not imported anywhere in the app`,
        );
    }

    const segments = new Set<string>();
    const versioning = this.config.versioning;

    for (const mod of this.container.modules) {
      for (const c of mod.controllers) {
        for (const def of getRoutes(c)) {
          // Checks every declared version now, before anything compiles.
          for (const v of routeVersions(c, def.key, versioning)) {
            const seg = versioning ? uriSegment(versioning, v) : '';

            if (seg !== '') segments.add(seg);
          }
        }
      }
    }

    this.uriSegments = [...segments];
  }

  /** The paths one controller route is served at (one per URI version, else one). */
  controllerRoute(
    mod: ModuleRef,
    controller: Class,
    key: string | symbol,
    method: HttpMethod,
    routePath: string,
  ): RoutePath[] {
    const own = joinPath(
      this.modulePaths.get(mod.type) ?? '',
      getControllerPrefix(controller) ?? '',
    );
    const logical = joinPath(own, routePath);
    const prefix = this.prefixFor(logical, method);
    const versioning = this.config.versioning;

    return routeVersions(controller, key, versioning).map((version) => {
      const seg = versioning ? uriSegment(versioning, version) : '';

      return {
        path: joinPath(prefix, seg, logical),
        base: joinPath(prefix, seg, own),
        version,
        versionBase: seg === '' ? undefined : joinPath(prefix, seg),
      };
    });
  }

  /** A gateway's upgrade path: the global prefix applies (unless excluded), versions don't. */
  gatewayPath(path: string): string {
    const logical = joinPath(path);

    return joinPath(this.prefixFor(logical, 'GET'), logical);
  }

  /** The global prefix as a path ('/api'), or undefined. */
  get globalPrefix(): string | undefined {
    return this.config.globalPrefix?.path;
  }

  /**
   * A middleware target and the same pattern under the global prefix and each URI version
   * segment, so `forRoutes('cats')` covers `/api/v2/cats` as well as an unprefixed `/cats`.
   * In a module with a RouterModule path, the pattern under that path is expanded too, so
   * `forRoutes('admin')` in a module at '/internal' covers `/api/internal/admin`.
   * Catch-alls and classes are returned as they are.
   */
  targetVariants(target: RouteTarget, module?: Class): RouteTarget[] {
    if (typeof target === 'function') return [target];

    const written = pathOf(target);

    if (isCatchAll(written)) return [target];

    const modulePath = module && this.modulePaths.get(module);
    const forms = modulePath ? [written, joinPath(modulePath, written)] : [written];
    const prefixes = ['', ...(this.globalPrefix ? [this.globalPrefix] : [])];
    const segs = ['', ...this.uriSegments];
    const out: RouteTarget[] = [];
    const seen = new Set<string>();

    for (const pattern of forms) {
      for (const p of prefixes) {
        for (const s of segs) {
          const path = p === '' && s === '' ? pattern : joinPath(p, s, pattern);

          if (seen.has(path)) continue;

          seen.add(path);
          out.push(typeof target === 'string' ? path : { ...target, path });
        }
      }
    }

    return out;
  }

  private prefixFor(logical: string, method: HttpMethod): string {
    const prefix = this.config.globalPrefix;

    return prefix && !isExcluded(prefix, logical, method) ? prefix.path : '';
  }
}
