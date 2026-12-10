import type { Class } from '@bunavel/core';

/**
 * One node of RouterModule.register(): every controller of `module` is served under `path`,
 * and each child under this node's path joined with its own. A bare module class as a child
 * means `{ path: '', module }`.
 */
export interface RouteTree {
  path: string;
  module?: Class;
  children?: Array<RouteTree | Class>;
}
