/*
 * amqplib and amqp-connection-manager are optional peers, loaded with import() the first
 * time an RMQ server or client connects. The shapes below are what the transport uses of
 * them, so this package typechecks (its sources ship as .ts) without them installed.
 */

/** A delivered message, as amqplib hands it over. */
export interface AmqpMessage {
  content: Buffer;
  fields: {
    deliveryTag: number;
    redelivered: boolean;
    exchange: string;
    routingKey: string;
    consumerTag?: string;
  };
  properties: {
    replyTo?: string;
    correlationId?: string;
    headers?: Record<string, unknown>;
    [key: string]: unknown;
  };
}

/** What a publish takes: amqplib's options (`persistent`, `headers`, `priority`...). */
export type PublishOptions = Record<string, unknown> & {
  correlationId?: string;
  replyTo?: string;
  persistent?: boolean;
  headers?: Record<string, unknown>;
};

/** An amqplib channel, as a channel wrapper's `setup` gets it. */
export interface AmqpChannel {
  assertQueue(queue: string, options?: object): Promise<{ queue: string }>;
  assertExchange(exchange: string, type: string, options?: object): Promise<unknown>;
  bindQueue(queue: string, exchange: string, pattern: string): Promise<unknown>;
  prefetch(count: number, global?: boolean): Promise<unknown>;
  consume(
    queue: string,
    onMessage: (message: AmqpMessage | null) => void,
    options?: object,
  ): Promise<{ consumerTag: string }>;
  cancel(consumerTag: string): Promise<unknown>;
  ack(message: AmqpMessage, allUpTo?: boolean): void;
  nack(message: AmqpMessage, allUpTo?: boolean, requeue?: boolean): void;
  reject(message: AmqpMessage, requeue?: boolean): void;
}

/** amqp-connection-manager's ChannelWrapper: re-runs `setup` on each reconnect. */
export interface ChannelWrapper {
  waitForConnect(): Promise<void>;
  publish(
    exchange: string,
    routingKey: string,
    content: Buffer,
    options?: PublishOptions,
  ): Promise<boolean>;
  sendToQueue(queue: string, content: Buffer, options?: PublishOptions): Promise<boolean>;
  close(): Promise<void>;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface ConnectionManager {
  createChannel(options: {
    json?: boolean;
    /** Default true: a ConfirmChannel, whose publishes resolve on the broker's confirm. */
    confirm?: boolean;
    setup: (channel: AmqpChannel) => Promise<void>;
  }): ChannelWrapper;
  isConnected(): boolean;
  /** The amqplib connection (a ChannelModel) while connected. */
  readonly connection: unknown;
  close(): Promise<void>;
  on(event: 'connect', listener: (arg: { connection: unknown; url: unknown }) => void): unknown;
  on(event: 'disconnect', listener: (arg: { err?: Error }) => void): unknown;
  on(event: 'connectFailed', listener: (arg: { err?: Error; url?: unknown }) => void): unknown;
  on(event: 'blocked', listener: (arg: { reason: string }) => void): unknown;
  on(event: 'unblocked' | 'error', listener: (arg?: unknown) => void): unknown;
}

export interface RmqPackage {
  connect(urls: unknown[], options?: object): ConnectionManager;
}

let loaded: Promise<RmqPackage> | undefined;

/** Loads amqp-connection-manager (and checks amqplib first, to name the one missing). */
export function loadRmq(): Promise<RmqPackage> {
  return (loaded ??= (async () => {
    try {
      // @ts-ignore optional peer, may not be installed
      await import('amqplib');
    } catch (error) {
      throw new Error(
        'The RMQ transport needs amqplib and amqp-connection-manager: bun add amqplib amqp-connection-manager',
        { cause: error },
      );
    }

    try {
      // @ts-ignore optional peer, may not be installed
      const pkg = (await import('amqp-connection-manager')) as Partial<RmqPackage> & {
        default?: RmqPackage;
      };

      return typeof pkg.connect === 'function' ? (pkg as RmqPackage) : pkg.default!;
    } catch (error) {
      throw new Error(
        'The RMQ transport needs amqp-connection-manager: bun add amqp-connection-manager',
        { cause: error },
      );
    }
  })().catch((error: unknown) => {
    loaded = undefined;
    throw error;
  }));
}
