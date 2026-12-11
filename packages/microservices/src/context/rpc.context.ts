import type { RequestScope } from '@bunavel/core';
import { abortFor, CallAbort } from '@bunavel/core/internal';
import type { RouteInfo, User } from '@bunavel/http';
import { messageHeader } from '../utils/message-headers';

declare module '@bunavel/http' {
  interface EnhancerContexts {
    rpc: RpcContext;
  }
}

/**
 * What guards, interceptors and filters get on a message handler: the payload, the pattern,
 * the transport's context and the handler's metadata. One allocation per message, shared by
 * every stage.
 *
 *   class ApiKeyGuard implements CanActivate<RpcContext> {
 *     canActivate(ctx: RpcContext) { return (ctx.data as { key?: string }).key === process.env.KEY; }
 *   }
 */
export class RpcContext<T = unknown, C = object> {
  /** Set by an authentication guard; undefined when anonymous. */
  user: User | undefined = undefined;
  /** @internal The message's observed call (logs, spans), when the app observes calls. */
  _observed: unknown = undefined;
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
  /**
   * The message's abort state, once something needs more than the transport's signal.
   * @internal
   */
  declare _call: CallAbort | undefined;
  /** @internal The handler the pipeline calls (see markHandler). */
  declare _handlerSelf: object | undefined;
  /** @internal */
  declare _handlerKey: string | symbol | undefined;
  /** @internal The packet's `headers` field, if it had one. */
  declare _headers: unknown;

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
    /** The transport's cancel or deadline signal, for a call it can abort (gRPC). */
    private readonly cancel?: AbortSignal,
  ) {}

  /**
   * The message's one signal: aborts when the transport cancels the call (a gRPC cancel or
   * deadline), when its streamed reply is stopped (a cancel, a closed connection, shutdown),
   * when an interceptor's `next({ signal })` signal aborts, or when a `@Timeout` on the
   * handler gives up.
   */
  get signal(): AbortSignal {
    return abortFor(this, this._callAbort()).signal;
  }

  /** Whether the message's call was aborted (see `signal`), without building the signal. */
  get aborted(): boolean {
    const call = this._call;

    return call ? abortFor(this, call).aborted : this.cancel?.aborted === true;
  }

  /** A checkpoint: throws the abort's reason if the call was aborted. */
  throwIfAborted(): void {
    const call = this._call;

    if (call) abortFor(this, call).throwIfAborted();
    else if (this.cancel?.aborted) throw this.cancel.reason;
  }

  /** @internal */
  get _baseSignal(): AbortSignal | undefined {
    return this.cancel;
  }

  /** @internal */
  _callAbort(): CallAbort {
    return (this._call ??= new CallAbort(this.cancel));
  }

  /** `'message'` (request–response) or `'event'`. */
  get kind(): 'message' | 'event' {
    return this.route.method === 'EVENT' ? 'event' : 'message';
  }

  /**
   * A header of the message, whatever the transport, its name's case ignored: the
   * transport's own (Kafka, NATS, AMQP and MQTT 5 headers, gRPC metadata) first, so a sender
   * can't mask one a broker or proxy set, else one a bunavel client sent (`send(...,
   * { headers })`, trace context, the request id). Numbers and bytes come back as text.
   *
   *   app.registerPreRequestHook((ctx, next) => tenants.run(ctx.header('x-tenant'), next));
   */
  header(name: string): string | undefined {
    return messageHeader(this._headers, this.transport as object, name);
  }

  /** Per-message bag for guards and interceptors to pass data along. */
  get state(): Map<unknown, unknown> {
    return (this._state ??= new Map());
  }

  /** Always `'rpc'`: tells it apart from an HTTP `Context`. */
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
