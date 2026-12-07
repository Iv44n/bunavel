import type { RequestScope } from '@bunavel/core';
import type { RouteInfo, User } from '@bunavel/http';

declare module '@bunavel/http' {
  interface EnhancerContexts {
    rpc: RpcContext;
  }
}

/**
 * What guards, interceptors and filters get on a message handler (Nest's `ExecutionContext`
 * switched to RPC): the payload, the pattern, the transport's context and the handler's
 * metadata. One allocation per message, shared by every stage.
 *
 *   class ApiKeyGuard implements CanActivate<RpcContext> {
 *     canActivate(ctx: RpcContext) { return (ctx.data as { key?: string }).key === process.env.KEY; }
 *   }
 */
export class RpcContext<T = unknown, C = object> {
  /** Set by an authentication guard; undefined when anonymous. */
  user: User | undefined = undefined;
  private _state: Map<unknown, unknown> | undefined = undefined;
  /**
   * This message's provider instances, when the handler or an enhancer is request-scoped.
   * @internal
   */
  declare _scope: RequestScope | undefined;
  /**
   * Set once the handler method itself is called (guards, validation and interceptors let
   * the message through), so a transport can tell a message refused before it.
   * @internal
   */
  declare _invoked: boolean | undefined;

  constructor(
    /** The pattern, as a route string (`'sum'`, `'{"cmd":"sum"}'`). */
    readonly pattern: string,
    /** The payload. Replaced by the parsed value when the handler declares a schema. */
    public data: T,
    /** The transport's context: `TcpContext`, `RedisContext`, `InProcessContext`, `NatsContext`, `RmqContext`. */
    readonly transport: C,
    /**
     * The handler, as guards read it on HTTP routes: `ctx.route.metadata.get(key)` works on
     * both. `method` is `'MESSAGE'` or `'EVENT'`, `path` the pattern.
     */
    readonly route: RouteInfo,
    /** The request's id; undefined for events. */
    readonly id: string | number | undefined,
  ) {}

  /** `'message'` (request–response) or `'event'`. */
  get kind(): 'message' | 'event' {
    return this.route.method === 'EVENT' ? 'event' : 'message';
  }

  /** Per-message bag for guards and interceptors to pass data along. */
  get state(): Map<unknown, unknown> {
    return (this._state ??= new Map());
  }

  /** Always `'rpc'`, as Nest's `context.getType()`: tells it apart from an HTTP `Context`. */
  getType(): 'rpc' {
    return 'rpc';
  }

  getData(): T {
    return this.data;
  }

  getContext(): C {
    return this.transport;
  }

  getPattern(): string {
    return this.pattern;
  }
}
