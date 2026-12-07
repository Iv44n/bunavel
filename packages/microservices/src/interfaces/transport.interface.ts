import type { WritePacket } from './packet.interface';

/** Writes one reply packet back to whoever sent the message. */
export type ReplyFn = (packet: WritePacket) => void | Promise<unknown>;

/**
 * What a server transport hands each decoded packet to. `context` builds the transport's
 * context (`TcpContext`, `RedisContext`, `InProcessContext`) for the pattern the packet resolved to.
 */
export interface MessageDispatcher {
  dispatch(packet: unknown, context: (pattern: string) => object, reply: ReplyFn): void;
  /** Whether `route` has a @MessagePattern handler (not only @EventPattern ones). */
  hasMessageHandler?(route: string): boolean;
}

/**
 * A server transport: moves packets in and replies out. Routing, the handler pipeline,
 * reply streaming and draining are the server's; a transport only deals with its wire.
 * Implement it to add a transport: `{ strategy: myTransport }`.
 */
export interface ServerTransport {
  /** For logs and errors: `'TCP'`, `'REDIS'`, `'IN_PROCESS'`, `'NATS'`. */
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

/** A request on the wire: the pattern is already serialized (Nest sends it as a string). */
export interface OutgoingRequest {
  pattern: string;
  data: unknown;
  id: string;
}

export interface OutgoingEvent {
  pattern: string;
  data: unknown;
}

/** A client transport, which `ClientProxy` drives. */
export interface ClientTransport {
  readonly connected: boolean;
  /** Connect now (otherwise the first send() or emit() does). */
  connect(): Promise<void>;
  /** Close the connection; requests in flight fail. */
  close(): Promise<void>;
  /** Send a request. Failures, including a lost connection, go to `handler.fail`. */
  send(packet: OutgoingRequest, handler: ReplyHandler): void;
  /** Forget a request (timed out or abandoned): later replies for it are dropped. */
  cancel(id: string): void;
  /** Send an event. Resolves once it is handed to the connection. */
  emit(packet: OutgoingEvent): Promise<void>;
}
