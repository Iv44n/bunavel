import type { RouteDefinition } from '@bunavel/http';

/** What the map writer reads from an app: `app.routeDefinitions()`. */
export interface RouteSource {
  routeDefinitions(): readonly RouteDefinition[];
}
