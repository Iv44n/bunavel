import type { InjectionToken, ModuleImport, Token } from '@bunavel/core';
import type { ClientProxy } from '../client/client-proxy';
import type { InProcessClientOptions } from './in-process-options.interface';
import type { RedisTransportOptions, TcpTransportOptions } from './microservice-options.interface';
import type { NatsTransportOptions } from './nats-options.interface';
import type { RmqTransportOptions } from './rmq-options.interface';
import type { KafkaTransportOptions } from './kafka-options.interface';
import type { MqttTransportOptions } from './mqtt-options.interface';
import type { GrpcTransportOptions } from './grpc-options.interface';
import type { ClientTransport } from './transport.interface';
import type { TextCodec } from './codec.interface';
import type { NoWireOptions, WireOptions } from './wire-options.interface';

/** Options every client takes. */
export interface ClientCommonOptions {
  /** ms before a send() rejects with RpcTimeoutError. Default 30_000; 0 or Infinity: none. */
  timeout?: number;
}

export interface TcpClientOptions extends ClientCommonOptions, WireOptions {
  transport: 'TCP';
  options?: TcpTransportOptions;
}

export interface RedisClientOptions extends ClientCommonOptions, WireOptions<TextCodec> {
  transport: 'REDIS';
  options?: RedisTransportOptions;
}

export interface NatsClientOptions extends ClientCommonOptions, WireOptions {
  transport: 'NATS';
  options?: NatsTransportOptions;
}

export interface RmqClientOptions extends ClientCommonOptions, WireOptions {
  transport: 'RMQ';
  options?: RmqTransportOptions;
}

export interface KafkaClientOptions extends ClientCommonOptions, WireOptions {
  transport: 'KAFKA';
  options?: KafkaTransportOptions;
}

export interface MqttClientOptions extends ClientCommonOptions, WireOptions {
  transport: 'MQTT';
  options?: MqttTransportOptions;
}

/** A gRPC client: its `timeout`, when set, is each call's deadline unless the call passes one. */
export interface GrpcClientOptions extends ClientCommonOptions, NoWireOptions {
  transport: 'GRPC';
  options: GrpcTransportOptions;
}

/** A client transport of your own. */
export interface CustomClientOptions extends ClientCommonOptions, NoWireOptions {
  customClass: () => ClientTransport;
}

export type ClientOptions =
  | TcpClientOptions
  | RedisClientOptions
  | InProcessClientOptions
  | NatsClientOptions
  | RmqClientOptions
  | KafkaClientOptions
  | MqttClientOptions
  | GrpcClientOptions
  | CustomClientOptions;

/** One entry of `ClientsModule.register()`: a client, injected with `injectClient(name)`. */
export type ClientProviderOptions = ClientOptions & {
  /** A string (inject it with `injectClient(name)`), or an InjectionToken. */
  name: string | InjectionToken<ClientProxy>;
};

export interface ClientsModuleAsyncEntry {
  name: string | InjectionToken<ClientProxy>;
  /** Modules that provide what `inject` lists. */
  imports?: ModuleImport[];
  useFactory: (...deps: never[]) => ClientOptions | Promise<ClientOptions>;
  inject?: Token[];
}

/** Options for one `send()`. */
export interface SendOptions {
  /** Overrides the client's timeout for this request. */
  timeout?: number;
  /** Abandon the request: it rejects with the signal's reason. */
  signal?: AbortSignal;
  /**
   * Iterated streamed replies: how many items may wait unread before the server holds its
   * source back (default 1024). `0` doesn't pace the stream.
   */
  credit?: number;
  /**
   * Text headers for the server (a tenant id, an API key), read there with
   * `ctx.header(name)`. Trace context the app adds wins over a header of the same name.
   */
  headers?: Record<string, string>;
}

/** Options of one `emit()`. */
export interface EmitOptions {
  /** As SendOptions' `headers`. */
  headers?: Record<string, string>;
}
