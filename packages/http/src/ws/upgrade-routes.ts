/**
 * The routes that upgrade to a WebSocket (a gateway's, the GraphQL subscriptions endpoint),
 * by their RouteInfo. A request's own `Upgrade` header can be forged on any route; this says
 * which routes the framework itself serves as upgrades. Registered globally, so duplicate
 * copies of this package agree.
 */
const UPGRADE_ROUTES = Symbol.for('bunavel:ws:upgrade-routes');
const registry = globalThis as { [UPGRADE_ROUTES]?: WeakSet<object> };
const routes: WeakSet<object> = (registry[UPGRADE_ROUTES] ??= new WeakSet());

/** @internal Marks `route` as a WebSocket upgrade route. */
export function markUpgradeRoute(route: object): void {
  routes.add(route);
}

/** @internal Whether `route` is a WebSocket upgrade route. */
export function isUpgradeRoute(route: unknown): boolean {
  return typeof route === 'object' && route !== null && routes.has(route);
}
