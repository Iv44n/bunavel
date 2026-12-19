import type { CanActivate } from '../http/interfaces/can-activate.interface';
import type { HttpMethod } from '../http/interfaces/http-method.interface';
import type { RouteSchemas } from '../http/interfaces/route-schemas.interface';

export interface RouteEntry {
  method: HttpMethod | '*';
  path: string;
  controller: string;
  handler: string;
}

/**
 * A compiled route with the details tools need, such as OpenAPI generation (see
 * `routeDefinitions()`). `routeList()` is the printable summary of the same routes.
 */
export interface RouteDefinition {
  kind: 'controller' | 'gateway' | 'mount' | 'static';
  method: HttpMethod | '*';
  path: string;
  /** The controller, gateway or @Mount() class; undefined for app.mount() and static files. */
  controller: Function | undefined;
  handler: string;
  /** Validation schemas declared on the route (controllers only). */
  schemas: RouteSchemas | undefined;
  /** Every guard that runs on the route, resolved: global, then class, then method. */
  guards: readonly CanActivate[];
  /** SetMetadata() values, class then method (what guards read from ctx.route.metadata). */
  metadata: ReadonlyMap<unknown, unknown>;
  /** The API version a controller route answers; undefined when unversioned or VERSION_NEUTRAL. */
  version?: string;
  /** An @Sse() route: it streams `text/event-stream` events. */
  sse?: boolean;
}
