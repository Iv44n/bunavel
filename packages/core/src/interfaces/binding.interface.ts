import type { RequestScope } from '../di/request-scope';

/**
 * A static instance, or (for request-scoped classes) a way to get the instance of a
 * given request. The HTTP layer compiles the first kind straight into routes.
 */
export type Binding<T> =
  | { scoped: false; instance: T }
  | { scoped: true; get(scope: RequestScope): T };
