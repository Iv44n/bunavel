import type { CanActivate } from '../http/interfaces/can-activate.interface';
import type { RouteDefinition, RouteEntry } from '../interfaces/route-definition.interface';
import type { CompiledGateway } from '../ws/gateway/gateway.types';

const NO_GUARDS: readonly CanActivate[] = [];
const NO_METADATA: ReadonlyMap<unknown, unknown> = new Map();

/** What a compile produced: routeList(), routeDefinitions() and the WebSocket gateways. */
export class RouteRegistry {
  readonly entries: RouteEntry[] = [];
  readonly definitions: RouteDefinition[] = [];
  readonly gateways: CompiledGateway[] = [];

  /** Start clean, so a retry after a failed compile can't duplicate anything. */
  clear(): void {
    this.entries.length = 0;
    this.definitions.length = 0;
    this.gateways.length = 0;
  }

  /** Records a compiled route in routeList() and routeDefinitions(). */
  record(
    entry: RouteEntry,
    detail: Pick<RouteDefinition, 'kind'> & Partial<RouteDefinition>,
  ): void {
    this.entries.push(entry);
    this.definitions.push({
      method: entry.method,
      path: entry.path,
      handler: entry.handler,
      controller: undefined,
      schemas: undefined,
      guards: NO_GUARDS,
      metadata: NO_METADATA,
      ...detail,
    });
  }

  /** Lists a route in routeList() only (HTML pages have no RouteDefinition). */
  list(entry: RouteEntry): void {
    this.entries.push(entry);
  }
}
