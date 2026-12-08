/** Keepalive settings, mapped onto grpc-js' `grpc.keepalive_*` and `grpc.http2.*` channel options. */
export interface GrpcKeepaliveOptions {
  keepaliveTimeMs?: number;
  keepaliveTimeoutMs?: number;
  keepalivePermitWithoutCalls?: number;
  http2MaxPingsWithoutData?: number;
  http2MinTimeBetweenPingsMs?: number;
  http2MinPingIntervalWithoutDataMs?: number;
  http2MaxPingStrikes?: number;
}

/**
 * The gRPC transport's options. The services come from `.proto` files (`protoPath`, loaded
 * with `@grpc/proto-loader` and its `loader` options) or from a `packageDefinition` loaded
 * already; `package` names the proto packages whose services are served or called.
 */
export interface GrpcTransportOptions {
  /** `host:port`. Server default `localhost:5000` (port 0 picks a free one: read `app.port`); client default the same. */
  url?: string;
  /** The proto package(s): `'hero'`, `'acme.hero.v1'`, or several. */
  package: string | string[];
  /** The `.proto` file(s). Give this or `packageDefinition`, not both. */
  protoPath?: string | string[];
  /** `@grpc/proto-loader` options (`keepCase`, `longs`, `enums`, `defaults`, `oneofs`, `includeDirs`...). */
  loader?: Record<string, unknown>;
  /** A package definition loaded already (`protoLoader.loadSync(...)`), instead of `protoPath`. */
  packageDefinition?: object;
  /**
   * Server: `ServerCredentials`; client: `ChannelCredentials` (grpc-js' own objects).
   * Default: insecure.
   */
  credentials?: unknown;
  /** grpc-js channel options (`'grpc.max_receive_message_length'`...). */
  channelOptions?: Record<string, unknown>;
  /** Bytes; `-1` for no limit. */
  maxSendMessageLength?: number;
  /** Bytes; `-1` for no limit. Default 4 MiB (grpc-js'). */
  maxReceiveMessageLength?: number;
  maxMetadataSize?: number;
  keepalive?: GrpcKeepaliveOptions;
  /** Server: called with the package definition and the grpc-js Server before services are added (reflection, health). */
  onLoadPackageDefinition?: (definition: object, server: unknown) => void;
}
