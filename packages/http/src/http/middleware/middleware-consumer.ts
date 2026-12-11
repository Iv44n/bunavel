import type { HttpMethod } from '../interfaces/http-method.interface';
import type {
  Middleware,
  MiddlewareGroup,
  MiddlewareItem,
  RouteTarget,
} from './middleware.interface';
import { isWildcard, METHODS, segments } from './route-matching';

/** Implement on a module to register middleware. */
export interface ConfiguresMiddleware {
  configure(consumer: MiddlewareConsumer): void;
}

export interface MiddlewareConfigProxy {
  /** Skip these routes (path patterns or `{ path, method, version }`). */
  exclude(
    ...routes: Array<string | { path: string; method?: HttpMethod; version?: string }>
  ): MiddlewareConfigProxy;
  /** Apply to these routes; returns the consumer for the next apply(). */
  forRoutes(...routes: RouteTarget[]): MiddlewareConsumer;
}

export class MiddlewareConsumer {
  /** @internal */
  readonly groups: MiddlewareGroup[] = [];

  /** Middleware run in the order given, before guards, interceptors and the handler. */
  apply(...items: MiddlewareItem[]): MiddlewareConfigProxy {
    if (items.length === 0) throw new Error('consumer.apply() needs at least one middleware');

    for (const item of items) checkItem(item, 'consumer.apply');

    const exclude: RouteTarget[] = [];
    const proxy: MiddlewareConfigProxy = {
      exclude: (...routes) => {
        for (const r of routes) checkTarget(r, 'exclude');

        exclude.push(...routes);

        return proxy;
      },
      forRoutes: (...routes) => {
        if (routes.length === 0) throw new Error('forRoutes() needs at least one route');

        for (const r of routes) checkTarget(r, 'forRoutes');

        this.groups.push({ items, include: routes, exclude });

        return this;
      },
    };

    return proxy;
  }
}

function checkTarget(target: unknown, where: string): void {
  if (typeof target === 'function') return;

  const path =
    typeof target === 'string'
      ? target
      : typeof target === 'object' &&
          target !== null &&
          typeof (target as { path?: unknown }).path === 'string'
        ? (target as { path: string }).path
        : undefined;

  if (path === undefined) {
    throw new Error(`${where}(): expected a path, a controller class or { path, method }`);
  }

  const version =
    typeof target === 'object' ? (target as { version?: unknown }).version : undefined;

  if (version !== undefined && (typeof version !== 'string' || version === '')) {
    throw new Error(`${where}('${path}'): version must be a version string such as '2'`);
  }

  const segs = segments(path);

  segs.forEach((seg, k) => {
    if (isWildcard(seg)) {
      if (k !== segs.length - 1) {
        throw new Error(`${where}('${path}'): a wildcard is only allowed as the last segment`);
      }
    } else if (seg.startsWith(':') && !/^:\w+$/.test(seg)) {
      throw new Error(
        `${where}('${path}'): unsupported pattern segment '${seg}'. Params are plain ':name' ` +
          "(no ':id?', ':id+' or regex); list each path, or use a trailing '/*'",
      );
    } else if (/[*(){}]/.test(seg)) {
      // '/admin*', '/a/**', ':id(\\d+)' would otherwise be literal segments that match nothing.
      throw new Error(
        `${where}('${path}'): unsupported pattern segment '${seg}'. Use exact segments, ':param', or a trailing '/*'`,
      );
    }
  });
  const method: unknown =
    typeof target === 'object' && target !== null
      ? (target as { method?: unknown }).method
      : undefined;

  if (method !== undefined && !METHODS.includes(method as string)) {
    throw new Error(
      `${where}('${path}'): method must be one of ${METHODS.join(', ')}, got ${String(method)}`,
    );
  }
}

/**
 * Shape check at registration. A class's `use` is checked once it's instantiated,
 * since it may be an instance field (`use = (ctx, next) => ...`).
 * @internal
 */
export function checkItem(item: unknown, where: string): void {
  if (typeof item === 'function') return;

  if (typeof item === 'object' && item !== null && typeof (item as Middleware).use === 'function')
    return;

  throw new Error(`${where}(): expected a middleware class, instance or function`);
}
