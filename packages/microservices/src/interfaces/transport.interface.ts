import type { ControlPacket, WritePacket } from './packet.interface';

/** Writes one reply packet back to whoever sent the message. */
export type ReplyFn = (packet: WritePacket) => void | Promise<unknown>;

/** How the dispatch of one packet ended, for transports that settle deliveries (RMQ). */
export interface DispatchResult {
  /** A handler ran (false: the packet was dropped or refused, or no handler matched). */
  handled: boolean;
  /**
   * A handler failed with an error no filter handled that isn't an RpcException (replied as
   * Internal server error); the RMQ transport's `nackOnInternalError` reads it.
   */
  internalError: boolean;
  /**
   * Every handler refused the message before its method ran: a guard denied it, its payload
   * failed validation, or an interceptor threw (even when a filter answered the error).
   */
  rejected: boolean;
  /**
   * A handler ended with an error no filter answered: a request replied with an error, or an
   * event handler (or the stream it returned) that threw. Kafka reads it to redeliver events.
   */
  failed: boolean;
  /** The first such error, as thrown (before it was serialized for the reply). */
  error?: unknown;
}

/**
 * Where ControlPackets come from: a connection (any object), or, where clients don't send
 * them on the request's own connection, an object with a `controlAddress: string` (the
 * subject, queue or channel the server reads them on, told to clients in `flow`). A peer with
 * `native: true` speaks the native wire: its clients always pace, so the wait for their
 * first credit counts from the first item (see StreamFlow).
 */
export type StreamPeer = object;

/** Called once per dispatched packet, once its handlers and replies are done. */
export type SettleFn = (result: DispatchResult) => void;

/**
 * What a server transport hands each decoded packet to. `context` builds the transport's
 * context (`TcpContext`, `RedisContext`, `InProcessContext`, `NatsContext`, `RmqContext`) for the pattern the
 * packet resolved to. `settle`, when given, is called once, after the handlers and their
 * replies are done (or at once for a packet no handler runs for). `signal`, when given, says
 * the requester went away (a cancelled gRPC call): the request stops counting as in flight
 * (a drain doesn't wait for it), though its handler runs on. A transport that passes both
 * `settle` and `signal` would let a drain finish before that request's settle runs.
 */
export interface MessageDispatcher {
  dispatch(
    packet: unknown,
    context: (pattern: string) => object,
    reply: ReplyFn,
    settle?: SettleFn,
    signal?: AbortSignal,
    /**
     * Who sent it (a connection), for transports that carry ControlPackets back: request ids
     * are unique per peer. Without it, credit and cancels are not honoured.
     */
    peer?: StreamPeer,
  ): void;
  /** The peer's connection closed: its streamed replies stop. */
  release?(peer: StreamPeer): void;
  /** Whether `route` has a @MessagePattern handler (not only @EventPattern ones). */
  hasMessageHandler?(route: string): boolean;
  /** The `extras` its handlers declared (`@MessagePattern(p, { extras: { qos: 1 } })`). */
  extrasOf?(route: string): Record<string, unknown> | undefined;
}

/**
 * A server transport: moves packets in and replies out. Routing, the handler pipeline,
 * reply streaming and draining are the server's; a transport only deals with its wire.
 * Implement it to add a transport: `{ strategy: myTransport }`.
 */
export interface ServerTransport {
  /** For logs and errors: `'TCP'`, `'REDIS'`, `'IN_PROCESS'`, `'NATS'`, `'RMQ'`. */
  readonly name: string;
  /** Start receiving. `routes` are the patterns handled (Redis subscribes to each). */
  listen(dispatcher: MessageDispatcher, routes: readonly string[]): Promise<void>;
  /**
   * Messages already on their way to this server are still delivered until stopAccepting()
   * resolves (NATS drains its subscriptions): the server handles them instead of refusing.
   */
  readonly deliversUntilStopped?: boolean;
  /** Take no new messages. Replies to messages in flight still go out. */
  stopAccepting(): Promise<void>;
  /** Close every connection. */
  close(): Promise<void>;
}

/** Where a request's replies go. */
export interface ReplyHandler {
  /** A reply packet carrying this request's id. */
  packet(packet: WritePacket): void;
  /** The request can't complete: not sent, or the connection was lost. */
  fail(error: Error): void;
}

/** A request on the wire: the pattern is already serialized (it is sent as a string). */
export interface OutgoingRequest {
  pattern: string;
  data: unknown;
  id: string;
  /** Items of a streamed reply the server may send before more credit (iterated replies). */
  credit?: number;
  /** Trace context and the request id for the server (see ReadPacket.headers). */
  headers?: Record<string, string>;
}

/** What a client transport may know of a request besides its packet. */
export interface SendInfo {
  /** ms the client waits for it, when it has a timeout (a transport may tell the server). */
  timeout?: number;
}

export interface OutgoingEvent {
  pattern: string;
  data: unknown;
  /** Trace context and the request id for the server (see ReadPacket.headers). */
  headers?: Record<string, string>;
}

/** A client transport, which `ClientProxy` drives. */
export interface ClientTransport {
  readonly connected: boolean;
  /** Connect now (otherwise the first send() or emit() does). */
  connect(): Promise<void>;
  /** Close the connection; requests in flight fail. */
  close(): Promise<void>;
  /** Send a request. Failures, including a lost connection, go to `handler.fail`. */
  send(packet: OutgoingRequest, handler: ReplyHandler, info?: SendInfo): void;
  /** Forget a request (timed out or abandoned): later replies for it are dropped. */
  cancel(id: string): void;
  /** Send an event. Resolves once it is handed to the connection. */
  emit(packet: OutgoingEvent): Promise<void>;
  /**
   * Send a ControlPacket about a request sent to `to.pattern`, to the address its server
   * gave (`to.address`, from the reply's `flow`) if any. Best effort: dropped if not
   * connected. Transports without it send no `credit`, so their streams are unpaced.
   */
  control?(packet: ControlPacket, to: { pattern: string; address?: string }): void;
  /**
   * Called when request `id` times out, before it is cancelled: what the transport makes of
   * the silence (a server on another wire), added to the RpcTimeoutError's message.
   */
  timeoutHint?(id: string): string | undefined;
}
