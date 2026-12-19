import type { RequestScope } from '@bunavel/core';
import { abortFor, CallAbort } from '@bunavel/core/internal';
import type { RouteInfo, User } from '../../http/context';
import type { WsClient } from '../client';
import type { WsNamespace } from '../namespace';
import type { WsServer } from '../server';

/**
 * What a `@SubscribeMessage` handler, and its guards, interceptors and filters, get for one
 * message: the client, the event, the data, the message's id, and the handler's metadata.
 * It also reads like an HTTP Context where that makes sense (`req`, `headers`, `cookies`, `user`,
 * `state`, `ip()`, `route.metadata`, the upgrade request's), so a guard written for HTTP
 * routes works on messages unchanged. One allocation per message, shared by every stage.
 *
 *   class RoomGuard implements CanActivate<WsContext> {
 *     canActivate(ctx: WsContext) { return ctx.client.isIn((ctx.data as { room: string }).room); }
 *   }
 */
export class WsContext<T = unknown> {
  /** This message's provider instances (the connection's scope). @internal */
  declare _scope: RequestScope | undefined;
  /** The message's abort state, once something needs more than the connection's. @internal */
  declare _call: CallAbort | undefined;
  /** @internal The handler the pipeline calls (see markHandler). */
  declare _handlerSelf: object | undefined;
  /** @internal */
  declare _handlerKey: string | symbol | undefined;
  /** @internal See `cookies`. */
  declare private _cookies: Bun.CookieMap | undefined;

  constructor(
    readonly client: WsClient,
    /** The message's event (its pattern). */
    readonly event: string,
    /** The message's data. Replaced by the parsed value when the handler declares a schema. */
    public data: T,
    /** The id the client sent with the message; its reply carries it. */
    readonly id: string | number | undefined,
    /** Every gateway's broadcasts: `ctx.server.to(room).emit(...)`. */
    readonly server: WsServer,
    /**
     * The handler, as guards read an HTTP route: `controller` is the gateway class, `handler`
     * the method, `method` 'MESSAGE', `path` the event, and `metadata` its @SetMetadata().
     */
    readonly route: RouteInfo,
  ) {}

  /** Always `'ws'`: tells it apart from an HTTP Context or an RpcContext. */
  getType(): 'ws' {
    return 'ws';
  }

  /**
   * The context an enhancer received, as a WsContext: `WsContext.create(ctx)` in an enhancer
   * shared between transports. Throws for any other context.
   */
  static create(ctx: unknown): WsContext {
    if (ctx instanceof WsContext) return ctx;

    throw new TypeError('WsContext.create(): not a WebSocket message context');
  }

  getClient(): WsClient {
    return this.client;
  }

  getData(): T {
    return this.data;
  }

  getPattern(): string {
    return this.event;
  }

  getId(): string | number | undefined {
    return this.id;
  }

  /** This gateway's rooms and clients: `ctx.namespace.to(room).emit(...)`. */
  get namespace(): WsNamespace {
    return this.client.namespace;
  }

  /** The upgrade request. */
  get req(): Request {
    return this.client.socket.data.req!;
  }

  /** The upgrade request's headers. */
  get headers(): Headers {
    return this.req.headers;
  }

  /**
   * The upgrade request's cookies, parsed from its Cookie header on first read (values
   * percent-decoded). Read-only in effect: a message has no response to set cookies on.
   */
  get cookies(): Bun.CookieMap {
    return (this._cookies ??= new Bun.CookieMap(this.req.headers.get('cookie') ?? ''));
  }

  /** The connection's user (set by the upgrade's guards; a message guard may set it). */
  get user(): User | undefined {
    return this.client.user;
  }

  set user(user: User | undefined) {
    this.client.user = user;
  }

  /** The connection's state: what the upgrade's guards put on ctx.state, shared by its messages. */
  get state(): Map<unknown, unknown> {
    return this.client.state;
  }

  ip(): string | undefined {
    return this.client.remoteAddress || undefined;
  }

  /**
   * The message's one signal: aborts when the connection closes (shutdown included), when an
   * interceptor's `next({ signal })` signal aborts, or when a `@Timeout` on the handler gives up.
   */
  get signal(): AbortSignal {
    return abortFor(this, this._callAbort()).signal;
  }

  /** Whether the message's call was aborted (see `signal`), without building the signal. */
  get aborted(): boolean {
    const call = this._call;

    return call ? abortFor(this, call).aborted : this.client._closed;
  }

  /**
   * A checkpoint: throws the abort's reason if the call was aborted. The connection closing
   * is a flag on the client, so the framework's checkpoints read it too at no cost.
   */
  throwIfAborted(): void {
    const call = this._call;

    if (call) abortFor(this, call).throwIfAborted();
    else if (this.client._closed) throw this.client._closeReason;
  }

  /**
   * @internal A framework checkpoint (before a guard, validation, an interceptor, the
   * handler): the call's own aborts (an interceptor's signal, a @Timeout), and the connection
   * closing only with `client` (@CancelOnDisconnect()), as on HTTP routes. So a message sent
   * just before its client went away is still handled by default.
   */
  _checkpoint(client: boolean): void {
    const call = this._call;

    if (call) {
      const own = abortFor(this, call);

      if (own.aborted && (client || own.reason !== this.client._closeReason)) throw own.reason;
    } else if (client && this.client._closed) throw this.client._closeReason;
  }

  /** @internal The connection's signal. */
  get _baseSignal(): AbortSignal {
    return this.client.signal;
  }

  /** @internal */
  _callAbort(): CallAbort {
    let call = this._call;

    if (call) return call;

    call = this._call = new CallAbort(this.client.signal);
    // Work an abort leaves running keeps the connection's scope open past its close.
    call.onHold = () => this.client._hold(this);

    return call;
  }
}
