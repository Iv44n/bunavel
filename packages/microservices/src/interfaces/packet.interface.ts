/** A message or event pattern: a string, or an object matched by its sorted keys (`{ cmd: 'sum' }`). */
export type Pattern = string | number | { readonly [key: string]: unknown };

/** What a client sends: `{ pattern, data }`, plus `id` for a request that wants a reply. */
export interface ReadPacket<T = unknown> {
  pattern: unknown;
  data: T;
  id?: string | number;
  /**
   * A client that reads a streamed reply at its own pace: the server sends this many items,
   * then waits for more credit (ControlPacket). A server that doesn't know it ignores it.
   */
  credit?: number;
  /**
   * Context for the server (trace context, the request id): `traceparent`, `tracestate`,
   * `x-request-id`. Carried as a packet field by transports that send the packet whole
   * (servers that don't know it ignore it), as native headers by Kafka.
   */
  headers?: Record<string, string>;
}

/**
 * Client to server, about a streamed reply in progress (no pattern: a server that doesn't
 * know these never gets one, see `flow`): `credit` allows that many more items,
 * `isDisposed: true` cancels the request (the server stops its source).
 */
export interface ControlPacket {
  id: string | number;
  credit?: number;
  isDisposed?: true;
}

/**
 * What a server answers, once per value: `{ id, response }`, `{ id, err }`, and
 * `isDisposed: true` on the last one (the @nestjs/microservices packet shape).
 */
export interface WritePacket<T = unknown> {
  id?: string | number;
  response?: T;
  err?: unknown;
  isDisposed?: boolean;
  status?: string;
  /**
   * On the first item of a streamed reply to a request with `credit`: this server honours
   * credit and cancels, so the client may send ControlPackets for it, to the address given
   * (a subject, a queue, a channel) where the transport needs one.
   */
  flow?: true | string;
}
