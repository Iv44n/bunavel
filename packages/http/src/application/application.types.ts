import type { HTMLBundle } from 'bun';
import type { BunHandler } from '../http/compiler/compiler.types';
import type { Mountable } from '../http/decorators/mount.decorator';
import type {
  MiddlewareFunction,
  MiddlewareGroup,
  RouteTarget,
} from '../http/middleware/middleware.interface';

export type HtmlRoute = { bundle: HTMLBundle; inProcess: BunHandler };
export type MountDef = {
  path: string;
  fetch: Mountable['fetch'];
  owner: string;
  controller?: Function;
  /** Only the path itself (and path/), not what's under it. */
  exact?: boolean;
};
export type MiddlewarePlan = {
  global: MiddlewareFunction[];
  groups: ResolvedGroup[];
  /** Some group targets specific paths (not just classes or '*'): routes check paths strictly. */
  pathTargeted: boolean;
};

export type ResolvedGroup = MiddlewareGroup & {
  fns: MiddlewareFunction[];
  module: string;
  /** Include targets that matched at least one route (the rest get a boot warning). */
  hits: Set<RouteTarget>;
};
