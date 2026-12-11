import type { CompiledHandler } from '../pipeline/pipeline.types';

export interface RouteHandlers {
  message: CompiledHandler | undefined;
  events: CompiledHandler[];
}

/** A server's compiled handlers by route: at most one message handler, any number of event handlers. */
export class HandlerRegistry {
  private readonly byRoute = new Map<string, RouteHandlers>();
  private readonly extrasByRoute = new Map<string, Record<string, unknown>>();

  add(route: string, handler: CompiledHandler, extras?: Record<string, unknown>): void {
    // Every handler of a route shares its subscription: their extras are merged.
    if (extras) this.extrasByRoute.set(route, { ...this.extrasByRoute.get(route), ...extras });

    let entry = this.byRoute.get(route);

    if (!entry) this.byRoute.set(route, (entry = { message: undefined, events: [] }));

    if (handler.kind === 'event') {
      entry.events.push(handler);

      return;
    }

    if (entry.message) {
      const a = entry.message.info;
      const b = handler.info;

      throw new Error(
        `Duplicate @MessagePattern('${route}'): ${a.controller.name}.${a.handler} and ${b.controller.name}.${b.handler}`,
      );
    }

    entry.message = handler;
  }

  get(route: string): RouteHandlers | undefined {
    return this.byRoute.get(route);
  }

  /** The `extras` of a route's handlers (`@MessagePattern(p, { extras })`), merged. */
  extras(route: string): Record<string, unknown> | undefined {
    return this.extrasByRoute.get(route);
  }

  routes(): string[] {
    return [...this.byRoute.keys()];
  }

  get size(): number {
    return this.byRoute.size;
  }
}
