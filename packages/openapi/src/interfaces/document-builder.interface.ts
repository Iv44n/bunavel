import type { Application, RouteDefinition } from '@bunavel/http';
import type { OperationObject, PathItemMethod } from './open-api-spec.interface';
import type { OpenApiEntry } from './openapi-meta.interface';

export type RouteLike = Pick<Application, 'routeDefinitions'>;

export type Pending = {
  route: RouteDefinition;
  meta: OpenApiEntry[];
  op: OperationObject;
  /** Names anonymous schemas that must be hoisted (recursive ones). */
  hint: string;
  /** 'GET /users/:id', for warnings. */
  label: string;
};

/** A path parameter: its name in the document, and the route's own name for it. */
export type PathParam = { name: string; source: string; wildcard: boolean };

/** A controller route placed in the document by RouteExplorer. */
export type ExploredRoute = {
  meta: OpenApiEntry[];
  path: string;
  method: PathItemMethod;
  params: PathParam[];
};
