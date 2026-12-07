/** A broker to connect to, as amqplib takes it: a URL, or its parts. */
export interface RmqUrl {
  protocol?: string;
  hostname?: string;
  port?: number;
  username?: string;
  password?: string;
  locale?: string;
  frameMax?: number;
  heartbeat?: number;
  vhost?: string;
}

/** amqp-connection-manager's options (`socketOptions`). */
export interface RmqSocketOptions {
  /** Default 5. */
  heartbeatIntervalInSeconds?: number;
  /** Default: `heartbeatIntervalInSeconds`. */
  reconnectTimeInSeconds?: number;
  /** Passed to amqplib's `connect()` (TLS, `timeout`, `clientProperties`...). */
  connectionOptions?: Record<string, unknown>;
  findServers?: () => string | string[] | Promise<string | string[]>;
  [key: string]: unknown;
}

/** amqplib's `assertQueue()` options. */
export interface RmqQueueOptions {
  durable?: boolean;
  exclusive?: boolean;
  autoDelete?: boolean;
  arguments?: Record<string, unknown>;
  messageTtl?: number;
  expires?: number;
  deadLetterExchange?: string;
  deadLetterRoutingKey?: string;
  maxLength?: number;
  maxPriority?: number;
  /** Don't assert the queue (read here as well as at the top level). */
  noAssert?: boolean;
  [key: string]: unknown;
}

/**
 * The RabbitMQ transport's options (client and server share them; each ignores those of
 * the other side).
 */
export interface RmqTransportOptions {
  /** Brokers to try, in order. Default: RMQ_URL, else `amqp://localhost`. */
  urls?: Array<string | RmqUrl>;
  /** The queue. Default `''` (the broker names a queue). */
  queue?: string;
  /** amqplib `assertQueue()` options. */
  queueOptions?: RmqQueueOptions;
  /** Unacknowledged messages the broker sends at once (0: no limit). Only with `noAck: false`. */
  prefetchCount?: number;
  /** Prefetch per channel rather than per consumer. Default false. */
  isGlobalPrefetchCount?: boolean;
  /**
   * Default true: the broker forgets a message once it is delivered. With false, acknowledge
   * each message yourself (`ctx.ack()`, or `ctx.getChannelRef().ack(ctx.getMessage())`); one
   * left unacknowledged is delivered again once the channel closes.
   */
  noAck?: boolean;
  /**
   * Server, with `noAck: false`: nack (without requeue) the message of a handler that fails
   * with an internal error (anything but an RpcException). Default false: it stays
   * unacknowledged until the channel closes, and is then delivered again.
   */
  nackOnInternalError?: boolean;
  /** Server: the consumer's tag. Default: the broker picks one. */
  consumerTag?: string;
  /** Client: the queue replies come on. Default `amq.rabbitmq.reply-to` (direct reply-to). */
  replyQueue?: string;
  /** Client: messages survive a broker restart (in a durable queue). Default false. */
  persistent?: boolean;
  /** Client: headers sent with every message. */
  headers?: Record<string, string>;
  /** Don't assert the queue (it must exist). Default false. */
  noAssert?: boolean;
  /** The exchange. Default `''`, or the queue's name with `wildcards` or a fanout exchange. */
  exchange?: string;
  /** Default `'topic'`. */
  exchangeType?: 'direct' | 'fanout' | 'topic' | 'headers' | (string & {});
  exchangeArguments?: Record<string, string>;
  /** Server: an extra routing key the queue is bound to on `exchange`. */
  routingKey?: string;
  /**
   * Route through a topic exchange (named after the queue unless `exchange` is set), with
   * `*` and `#` in patterns. Default false.
   */
  wildcards?: boolean;
  /** Largest message body, in bytes. Default 16 MiB. A larger one is skipped (or fails a request). */
  maxMessageSize?: number;
  /** Server: connection attempts before listen() fails. Default -1: forever. */
  maxConnectionAttempts?: number;
  /** amqp-connection-manager options: heartbeat, reconnect delay, connectionOptions. */
  socketOptions?: RmqSocketOptions;
  /** Client: ms connect() waits for the broker. Default 10_000. */
  connectTimeout?: number;
  /**
   * Join the frames amqplib writes in one pass into one socket write (fewer syscalls, less CPU
   * per message). A connection whose amqplib internals differ from those expected is left as
   * it is. Default true; false leaves every connection as amqplib writes it.
   */
  batchWrites?: boolean;
  /**
   * Wait for the broker to confirm each message it takes. Default true: a publish resolves
   * once the broker has the message, and one it refuses or loses fails it.
   *
   * With false, the channel doesn't use publisher confirms: a server's replies and a client's
   * events and requests resolve once amqplib takes them for the socket, so a message can be
   * lost, unnoticed, when the connection or the broker fails before it arrives. A request
   * still learns of it: when the connection drops the client fails the requests it already
   * published (whatever `replyQueue`), and one the broker drops times out. Publishing still waits while
   * amqplib's buffer for the channel is full, so a flood can't outgrow memory.
   */
  confirm?: boolean;
}
