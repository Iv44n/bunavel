/** Metadata key of a class's `@MessagePattern` / `@EventPattern` handlers. */
export const PATTERNS = Symbol.for('bunavel:microservices:patterns');

/** The built-in transports. */
export const Transport = {
  TCP: 'TCP',
  REDIS: 'REDIS',
  /** Client and server in one process, with no sockets. */
  IN_PROCESS: 'IN_PROCESS',
  NATS: 'NATS',
  RMQ: 'RMQ',
  KAFKA: 'KAFKA',
  MQTT: 'MQTT',
  GRPC: 'GRPC',
} as const;
export type Transport = (typeof Transport)[keyof typeof Transport];

// Error texts, word for word as @nestjs/microservices sends them, so its clients see the same
// thing.
export const NO_MESSAGE_HANDLER =
  'There is no matching message handler defined in the remote service.';
export const noEventHandler = (pattern: string): string =>
  `There is no matching event handler defined in the remote service. Event pattern: ${pattern}`;
export const UNKNOWN_EXCEPTION_MESSAGE = 'Internal server error';
export const FORBIDDEN_MESSAGE = 'Forbidden resource';
/** The reply to a call that was aborted (an interceptor's signal, a timeout) and threw so. */
export const ABORTED_MESSAGE = 'The call was aborted';
export const SHUTTING_DOWN_MESSAGE = 'The remote service is shutting down';

export const TCP_DEFAULT_HOST = 'localhost';
export const TCP_DEFAULT_PORT = 3000;
export const REDIS_DEFAULT_URL = 'redis://localhost:6379';
/** The in-process bus used when `options.name` is left out. */
export const IN_PROCESS_DEFAULT_NAME = 'default';
export const NATS_DEFAULT_URL = 'nats://localhost:4222';
export const MQTT_DEFAULT_URL = 'mqtt://localhost:1883';
export const GRPC_DEFAULT_URL = 'localhost:5000';

/** Largest TCP frame, in characters of its JSON (default `maxBufferSize`). */
export const DEFAULT_MAX_BUFFER_SIZE = 16 * 1024 * 1024;
/** Longest packet id a server accepts (the limit @nestjs/microservices enforces). */
export const MAX_PACKET_ID_LENGTH = 256;
/** A string pattern is parsed as JSON only up to this length, as @nestjs/microservices does. */
export const MAX_JSON_PATTERN_LENGTH = 1024 * 1024;
/** Default `ClientProxy` request timeout, in ms. */
export const DEFAULT_REQUEST_TIMEOUT = 30_000;
/** Default time `close()` waits for in-flight handlers, in ms. */
export const DEFAULT_DRAIN_TIMEOUT = 10_000;
/** Bytes buffered for one TCP peer beyond which it's dropped. */
export const DEFAULT_MAX_SEND_BUFFER = 128 * 1024 * 1024;
/** Bytes buffered for one TCP peer beyond which replies wait and reading pauses. */
export const DEFAULT_HIGH_WATER_MARK = 256 * 1024;
/** ms a TCP peer may stay silent mid-frame. */
export const DEFAULT_INCOMPLETE_MESSAGE_TIMEOUT = 30_000;
/** ms a peer may leave its send queue backlogged before it's dropped. */
export const DEFAULT_WRITE_STALL_TIMEOUT = 30_000;
/** ms a TCP frame may take from its first byte to its last. */
export const DEFAULT_MESSAGE_RECEIVE_TIMEOUT = 300_000;
/** ms close() waits for queued bytes to go out before dropping connections. */
export const CLOSE_FLUSH_TIMEOUT = 1000;
/** Default ms a client waits for a TCP connection or for Redis to connect. */
export const DEFAULT_CONNECT_TIMEOUT = 10_000;
/** Items of a streamed reply a client buffers before the server waits for it to read on. */
export const DEFAULT_STREAM_CREDIT = 1024;
/** ms a server holds a stream paused for credit before giving the client up. */
export const STREAM_CREDIT_TIMEOUT = 300_000;
/**
 * ms a paced stream, its first credit spent, waits for the client's first ControlPacket
 * before it goes on unpaced (the way back doesn't work: a broker's permissions). For a native
 * client, which answers the first item at once, counted from the first item.
 */
export const STREAM_HANDSHAKE_TIMEOUT = 1000;
/** ms a client waiting on a paced stream lets pass before it sends its credit again. */
export const STREAM_CREDIT_RESEND = 1000;
/** ms close() waits for stopped streams to send their last packet and finish. */
export const CLOSE_STREAMS_TIMEOUT = 1000;
/** Emissions an Observable may run ahead of its reader before the server warns (once). */
export const OBSERVABLE_HIGH_WATER = 10_000;
