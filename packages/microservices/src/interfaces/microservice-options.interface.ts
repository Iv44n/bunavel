import type { RedisOptions as BunRedisOptions, TLSOptions } from 'bun';
import type { InProcessMicroserviceOptions } from './in-process-options.interface';
import type { NatsTransportOptions } from './nats-options.interface';
import type { RmqTransportOptions } from './rmq-options.interface';
import type { KafkaTransportOptions } from './kafka-options.interface';
import type { MqttTransportOptions } from './mqtt-options.interface';
import type { GrpcTransportOptions } from './grpc-options.interface';
import type { PreRequestHook } from './pre-request-hook.interface';
import type { ServerTransport } from './transport.interface';
import type { TextCodec } from './codec.interface';
import type { NoWireOptions, WireOptions } from './wire-options.interface';

export interface TcpTransportOptions {
  /** Default `'localhost'`. */
  host?: string;
  /** Default 3000; 0 picks a free port (read it from `server.port`). */
  port?: number;
  /**
   * Largest frame: in characters of its JSON on the 'nest' wire, in bytes on the native one.
   * Default 16Mi. Bigger closes the connection.
   */
  maxBufferSize?: number;
  /**
   * TLS for `Bun.listen` / `Bun.connect`. A server needs its `key` and `cert`; a client may
   * pass `true` (the system CAs).
   */
  tls?: TLSOptions | boolean;
  /**
   * Bytes queued for one peer that isn't reading beyond which its connection is dropped.
   * Default 128 MiB; 0: no limit.
   */
  maxSendBuffer?: number;
  /**
   * Server: ms a peer may stay silent in the middle of a frame before its connection is
   * dropped. Default 30_000; 0: none.
   */
  incompleteMessageTimeout?: number;
  /**
   * Server: ms a frame may take from its first byte to its last, however steadily it
   * trickles in. Default 300_000; 0: none.
   */
  messageReceiveTimeout?: number;
  /**
   * Server: ms a peer may take no bytes at all while more than the high-water mark is queued
   * for it (its requests and streamed replies paused) before its connection is dropped. A
   * slow peer that keeps taking some is never dropped. Default 30_000; 0: never.
   */
  writeStallTimeout?: number;
  /** Server: connections accepted at once; more are closed on arrival. Default: no limit. */
  maxConnections?: number;
  /** Client: ms to wait for the connection. Default 10_000. */
  connectTimeout?: number;
}

export type RedisTransportOptions = BunRedisOptions & {
  /** Default: REDIS_URL / VALKEY_URL, else `redis://localhost:6379`. */
  url?: string;
  /** Instead of `url`. */
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  db?: number;
  /**
   * Reuse a RedisModule connection (`'default'`, or a `forRoot({ name })` name) instead of
   * opening one: its client publishes, and its RedisPubSub subscribes.
   */
  connection?: string;
  /**
   * Server: subscribe to each pattern as a Redis glob (PSUBSCRIBE), so `@MessagePattern('users.*')`
   * answers requests sent to `users.created`; replies go to `<channel>.reply`. Needs `url`
   * (or host/port), not `connection`. Default false.
   */
  wildcards?: boolean;
  /**
   * Native wire only: requests and events go in a Redis stream per pattern, read through a
   * consumer group (each request handled by one server of the group, each event by every
   * group), instead of pub/sub; replies still come back over pub/sub, on a channel of each
   * client's own. `true` takes the defaults. Not with `wildcards`, nor on Redis Cluster.
   */
  streams?: boolean | RedisStreamsOptions;
  /**
   * Server, with `wildcards`: longest channel a request may come on through a pattern (the
   * sender picks it, and every reply goes to a copy of it). Longer ones are dropped. Default
   * 1024; 0: no limit (any client can then make the server publish on channels as long as
   * it likes).
   */
  maxWildcardChannelLength?: number;
  /**
   * Server, with `wildcards`: largest message kept from the pattern subscription, in bytes,
   * counted as Redis frames it (its pattern and channel too); a bigger one is skipped (with a
   * warning) and the connection kept. Default 16 MiB.
   */
  maxBufferSize?: number;
};

/** The `streams` option of the Redis transport (native wire). */
export interface RedisStreamsOptions {
  /**
   * Server: its consumer group. Servers of one service share one, so each request goes to
   * one of them; services that each handle an event take groups of their own. Default
   * `'bunavel'`.
   */
  group?: string;
  /** Client: entries a pattern's stream is capped near (`XADD MAXLEN ~`). Default 100_000. */
  maxLength?: number;
  /** Prefix of the stream keys and reply channels, the same on servers and clients. Default `'bv'`. */
  prefix?: string;
  /** Server: ms a read blocks for (keep it under the client's `idleTimeout`). Default 2000. */
  block?: number;
  /** Server: entries it reads at once and runs at most at a time. Default 64. */
  count?: number;
  /**
   * Server: deliveries of an entry (a run that never acked: its server died, or an event
   * handler failed) before it is moved to the pattern's `<prefix>:{<pattern>}:dead` stream.
   * Default 5.
   */
  maxDeliveries?: number;
  /**
   * Server: ms an entry stays pending before another server of the group takes it over and
   * runs it again. Longer than the longest handler. Default 60_000. Taking entries over needs
   * XCLAIM in the Redis user's ACL.
   */
  claimIdle?: number;
  /**
   * Server: ms between its passes over pending entries (jittered by up to 20 %). Stretched by
   * that 20 %, it must stay below `claimIdle`, or the server refuses to start. Default 30_000.
   */
  claimInterval?: number;
}

/** Options every server takes, whatever its transport. */
export interface MicroserviceCommonOptions {
  /**
   * How long close() waits for handlers in flight (and their replies) before closing
   * connections, in ms. Default 10_000. As a positive number it also caps how long a
   * handler an abort left running keeps its scope and in-flight slot (then they are
   * released with a warning); otherwise that cap is 30 s, so held work always ends.
   */
  drainTimeout?: number;
  /**
   * How long a streamed reply its client paces waits for the client to read on (to grant
   * credit) before it is stopped and answered with an error, in ms. Default 300_000.
   */
  streamCreditTimeout?: number;
  /**
   * Hybrid apps only: run the HTTP app's global guards, interceptors and filters on message
   * handlers too. They then get an `RpcContext`. Default false.
   */
  inheritAppConfig?: boolean;
  /**
   * The default for @CancelOnDisconnect() on this server's handlers: when the transport
   * cancels a call (a gRPC cancel or deadline), the outermost interceptor's next() rejects at
   * once. Default false.
   */
  cancelOnDisconnect?: boolean;
  /**
   * Run before guards on every message and event this server handles, in order, ahead of
   * those `registerPreRequestHook()` adds: functions `(ctx, next)`, or classes (or objects)
   * with `handle(ctx, next)`, classes being the providers of the modules that list them.
   */
  preRequestHooks?: PreRequestHook[];
}

export interface TcpMicroserviceOptions extends MicroserviceCommonOptions, WireOptions {
  transport: 'TCP';
  options?: TcpTransportOptions;
}

export interface RedisMicroserviceOptions
  extends MicroserviceCommonOptions, WireOptions<TextCodec> {
  transport: 'REDIS';
  options?: RedisTransportOptions;
}

export interface NatsMicroserviceOptions extends MicroserviceCommonOptions, WireOptions {
  transport: 'NATS';
  options?: NatsTransportOptions;
}

export interface RmqMicroserviceOptions extends MicroserviceCommonOptions, WireOptions {
  transport: 'RMQ';
  options?: RmqTransportOptions;
}

export interface KafkaMicroserviceOptions extends MicroserviceCommonOptions, WireOptions {
  transport: 'KAFKA';
  options?: KafkaTransportOptions;
}

export interface MqttMicroserviceOptions extends MicroserviceCommonOptions, WireOptions {
  transport: 'MQTT';
  options?: MqttTransportOptions;
}

export interface GrpcMicroserviceOptions extends MicroserviceCommonOptions, NoWireOptions {
  transport: 'GRPC';
  options: GrpcTransportOptions;
}

/** A transport of your own, given as `strategy`. */
export interface CustomMicroserviceOptions extends MicroserviceCommonOptions, NoWireOptions {
  strategy: ServerTransport;
}

export type MicroserviceOptions =
  | TcpMicroserviceOptions
  | RedisMicroserviceOptions
  | InProcessMicroserviceOptions
  | NatsMicroserviceOptions
  | RmqMicroserviceOptions
  | KafkaMicroserviceOptions
  | MqttMicroserviceOptions
  | GrpcMicroserviceOptions
  | CustomMicroserviceOptions;
