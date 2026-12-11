import type { RouteDefinition } from '@bunavel/http';
import type { ExploredRoute, PathParam } from './interfaces/document-builder.interface';
import type { PathItemMethod, PathItemObject } from './interfaces/open-api-spec.interface';
import { getOpenApiMeta } from './utils/get-openapi-meta.util';
import { toOpenApiPath } from './utils/to-openapi-path.util';
import { warn } from './utils/warn.util';

/** Collects the controller routes to document and places each at its OpenAPI path. */
export class RouteExplorer {
  // '/p/{}' → the first templated path with that shape and its parameter names.
  private readonly shapes = new Map<string, { path: string; names: string[] }>();

  /**
   * A route's declarations, document path, method and path parameters; undefined for routes
   * left out of the document. `paths` holds the operations placed so far.
   */
  explore(
    route: RouteDefinition,
    paths: Record<string, PathItemObject>,
  ): ExploredRoute | undefined {
    if (route.kind !== 'controller' || route.method === '*' || !route.controller) return undefined;

    const meta = getOpenApiMeta(route.controller, route.handler);

    if (meta.some((m) => m.kind === 'exclude')) return undefined;

    const converted = toOpenApiPath(route.path);
    const method = route.method.toLowerCase() as PathItemMethod;
    // OpenAPI treats '/p/{id}' and '/p/{pid}' as the same path, which may appear only once:
    // a later route (GET /p/:id, POST /p/:pid) uses the first route's parameter names. A
    // ':param' and a '*' rest segment are different routes, so they never merge.
    let k = 0;
    const shape = converted.path.replaceAll(/\{[^}]*\}/g, () =>
      converted.params[k++]?.wildcard ? '{*}' : '{}',
    );
    const first = this.shapes.get(shape);
    let path = converted.path;
    let names = converted.params.map((p) => p.name);

    if (!first) this.shapes.set(shape, { path, names });
    else if (!paths[first.path]?.[method]) ({ path, names } = first);
    else if (first.path !== path) {
      warn(
        `${route.method} ${route.path}: '${path}' is equivalent to '${first.path}', which ` +
          `already has a ${route.method}; both are listed, but OpenAPI tools may reject that`,
      );
    }

    // Still taken ('/f/:name' and '/f/*name' both give '/f/{name}'): rename the last parameter.
    const taken = (p: string) => paths[p]?.[method] !== undefined;

    while (names.length > 0 && taken(path)) {
      names = [...names.slice(0, -1), `${names.at(-1)}_`];
      let i = 0;

      path = path.replaceAll(/\{[^}]*\}/g, () => `{${names[i++]}}`);
    }

    const params: PathParam[] = converted.params.map((p, i) => ({
      name: names[i] ?? p.name,
      source: p.name,
      wildcard: p.wildcard,
    }));

    return { meta, path, method, params };
  }
}
