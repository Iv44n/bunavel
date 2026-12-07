/**
 * Options of the NATS transport: the connection options of `@nats-io/transport-node`'s
 * `connect()`, passed through as they are, plus the transport's own (`queue`, `headers`).
 * The common ones are typed here; any other connection option is passed on too.
 */
export interface NatsTransportOptions {
  /** Server URLs. Default: NATS_URL, else `nats://localhost:4222`. */
  servers?: string | string[];
  /** Server: the queue group every subscription joins, so each message goes to one member. */
  queue?: string;
  /** Client: headers set on every message it sends (a `NatsRecord`'s headers win). */
  headers?: Record<string, string>;
  /**
   * Client: prefix of its reply subjects, `<inboxPrefix>.<random>.<id>`: it needs permission
   * to subscribe to `<inboxPrefix>.>`. Default `_INBOX`.
   */
  inboxPrefix?: string;
  /**
   * Client: requests and events made while disconnected are held, in order, and published
   * after the reconnect; past this many, more fail with RpcConnectionError. Default 10_000.
   */
  maxHeld?: number;
  /**
   * Client: ms an event waits for the reconnect before `emit()` rejects with
   * RpcConnectionError (a request waits for its own timeout). Default 30_000.
   */
  holdTimeout?: number;
  /**
   * Client: whether `emit()` waits for the NATS server. Default false: it resolves once the
   * event is handed to the connection, so an event can be lost, unnoticed, when the connection
   * or the server fails before it arrives. Once about 1 MiB went out since the last flush, the
   * next event waits for one, so a flood can't outgrow memory.
   *
   * With true, `emit()` resolves once the server acknowledged a flush sent after the event
   * (shared by the events published together): the server has it. Core NATS keeps no copy,
   * so even then a subscriber isn't guaranteed to receive it. Requests are unaffected: they
   * have replies.
   */
  confirm?: boolean;
  /** Connection name, shown by the server's monitoring. */
  name?: string;
  user?: string;
  pass?: string;
  token?: string;
  /** TLS options of nats.js (`{ ca, cert, key }`, or `null` to refuse TLS). */
  tls?: unknown;
  /** nats.js credentials (`credsAuthenticator()`, `nkeyAuthenticator()`...). */
  authenticator?: unknown;
  /** ms to wait for the first connection. nats.js' default: 20_000. */
  timeout?: number;
  /** Reconnect after a lost connection. Default true. */
  reconnect?: boolean;
  /**
   * Reconnect attempts per server; -1: forever. Default: -1 for a server (one that gave up
   * would receive nothing), nats.js' 10 for a client.
   */
  maxReconnectAttempts?: number;
  /** ms between attempts on one server. nats.js' default: 2000. */
  reconnectTimeWait?: number;
  /** Keep trying at startup when no server is up, instead of failing. */
  waitOnFirstConnect?: boolean;
  pingInterval?: number;
  maxPingOut?: number;
  noEcho?: boolean;
  noRandomize?: boolean;
  ignoreClusterUpdates?: boolean;
  debug?: boolean;
  /** Any other `connect()` option of nats.js. */
  [option: string]: unknown;
}
