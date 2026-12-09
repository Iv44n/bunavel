import type { RedisOptions as BunRedisOptions, TLSOptions } from 'bun';
import type { InProcessMicroserviceOptions } from './in-process-options.interface';
import type { NatsTransportOptions } from './nats-options.interface';
import type { RmqTransportOptions } from './rmq-options.interface';
import type { KafkaTransportOptions } from './kafka-options.interface';
import type { MqttTransportOptions } from './mqtt-options.interface';
import type { GrpcTransportOptions } from './grpc-options.interface';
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

/** Options every server takes, whatever its transport. */
export interface MicroserviceCommonOptions {
  /**
   * How long close() waits for handlers in flight (and their replies) before closing
   * connections, in ms. Default 10_000.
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
