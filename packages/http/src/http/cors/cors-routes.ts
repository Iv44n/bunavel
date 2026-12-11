import type { RouteDefinition } from '../../interfaces/route-definition.interface';
import type { BunHandler } from '../compiler/compiler.types';
import type { HttpMethod } from '../interfaces/http-method.interface';
import { Router, type Routes } from '../router/router';
import { CORS_OPTIONS } from './cors.constants';

/** The metadata of the @Cors() route a preflight asks about. @internal */
export type CorsRouteLookup = (
  method: string,
  path: string,
) => ReadonlyMap<unknown, unknown> | undefined;

const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

/**
 * Finds the @Cors() options of the controller route a preflight is for, matched as Bun
 * matches the real request (so `/cats/me` without @Cors() isn't taken for `/cats/:id`).
 * Routes for every method (mounts) take preflights for any method.
 * Undefined when no route has any.
 * @internal
 */
export function corsRouteLookup(defs: readonly RouteDefinition[]): CorsRouteLookup {
  if (!defs.some((d) => d.metadata.has(CORS_OPTIONS))) return () => undefined;

  const options = new Map<BunHandler, ReadonlyMap<unknown, unknown> | undefined>();
  const routes: Routes = {};

  for (const d of defs) {
    if (d.kind !== 'controller' && d.kind !== 'mount') continue;

    const marker: BunHandler = () => undefined;

    options.set(marker, d.metadata.has(CORS_OPTIONS) ? d.metadata : undefined);
    // A route for every method ('*') takes preflights for each of them.
    const slot = (routes[d.path] ??= {});

    for (const m of d.method === '*' ? METHODS : [d.method]) slot[m] ??= marker;
  }

  const router = new Router(routes);

  return (method, path) => {
    const match = router.match(method.toUpperCase(), path);

    return match ? options.get(match.handler) : undefined;
  };
}
