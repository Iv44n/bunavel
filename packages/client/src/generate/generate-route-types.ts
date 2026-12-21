import { dirname, resolve } from 'node:path';
import type { RouteDefinition } from '@bunavel/http';
import type { RouteSource, RouteTypesOptions, RouteTypesResult } from '../interfaces';
import { sameMap } from '../utils/same-map';
import { locateControllers } from './locate-controllers';
import { clientRoutes, routeTypesSource } from './route-types-source';

/**
 * Routes the map can hold: one per 'METHOD /path'. A second route on the same method and path
 * (header or media-type versioning) is skipped, since a call can't choose between them.
 */
function distinct(routes: readonly RouteDefinition[], skipped: string[]): RouteDefinition[] {
  const seen = new Map<string, RouteDefinition>();

  return routes.filter((r) => {
    const key = `${r.method} ${r.path}`;
    const first = seen.get(key);

    if (!first) {
      seen.set(key, r);

      return true;
    }

    skipped.push(
      `${key} (${r.controller!.name}.${r.handler}): ${first.controller!.name}.${first.handler} ` +
        'already answers it (a version picked by header or media type)',
    );

    return false;
  });
}

/**
 * The typed client's map for an app's routes, and whether it differs from `outFile` (by more
 * than formatting). The routes are read as the app is set up when this runs: call it after
 * setGlobalPrefix() or enableVersioning() when the served app has them.
 */
export async function routeTypes(
  app: RouteSource,
  options: RouteTypesOptions,
): Promise<RouteTypesResult> {
  const outFile = resolve(options.outFile);
  const srcDir = resolve(options.srcDir ?? dirname(outFile));
  const skipped: string[] = [];
  const routes = distinct(clientRoutes(app.routeDefinitions()), skipped);
  const { sources, failed } = await locateControllers(
    [...new Set(routes.map((r) => r.controller!))],
    srcDir,
  );

  for (const reason of failed) skipped.push(`could not import ${reason}`);

  const kept = routes.filter((r) => {
    if (sources.has(r.controller!)) return true;

    skipped.push(
      `${r.method} ${r.path}: ${r.controller!.name} is not exported from a file in ${srcDir}`,
    );

    return false;
  });
  const source = routeTypesSource(kept, sources, outFile, options.clientImport ?? 'bunavel/client');
  const current = Bun.file(outFile);
  const changed = !(await current.exists()) || !sameMap(await current.text(), source);

  return { source, changed, skipped };
}

/** routeTypes(), then writes `outFile` when it changed. */
export async function writeRouteTypes(
  app: RouteSource,
  options: RouteTypesOptions,
): Promise<RouteTypesResult> {
  const result = await routeTypes(app, options);

  if (result.changed) await Bun.write(resolve(options.outFile), result.source);

  return result;
}
