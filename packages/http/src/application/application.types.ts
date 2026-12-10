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
  upgrade?: Mountable['upgrade'];
  owner: string;
  controller?: Function;
  /** Only the path itself (and path/), not what's under it. */
  exact?: boolean;
  /** `false`: not observed (see Mountable.observe). */
  observe?: boolean;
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
  /** The include targets as written in forRoutes(). */
  written: readonly RouteTarget[];
  /** For each entry of `include`, the index in `written` it was expanded from. */
  includeSource: readonly number[];
};

/** What Application plugs into ApplicationContext's init() and close(). */
export type ContextHost = {
  /** init()'s first step, before onModuleInit and onApplicationBootstrap. */
  prepare(): void;
  /**
   * close()'s step between beforeApplicationShutdown and onApplicationShutdown: stop
   * accepting requests. Returns undefined when there is nothing to stop.
   */
  stop(timeout: number): Promise<void> | undefined;
};
