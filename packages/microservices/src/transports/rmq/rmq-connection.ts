import type { RmqTransportOptions } from '../../interfaces/rmq-options.interface';
import { type ConnectionManager, loadRmq, type PublishOptions } from './rmq-package';
import { batchManagerWrites } from './rmq-socket-batching';
import {
  RMQ_DEFAULT_MAX_MESSAGE_SIZE,
  RMQ_DEFAULT_QUEUE,
  RMQ_DEFAULT_URL,
  RMQ_MAX_SHORT_STRING_LENGTH,
} from './rmq.constants';

/** `urls`, else RMQ_URL, else `amqp://localhost`. */
export function rmqUrls(options: RmqTransportOptions): unknown[] {
  return options.urls?.length ? options.urls : [process.env.RMQ_URL ?? RMQ_DEFAULT_URL];
}

/** An amqp-connection-manager connection (it connects now, and reconnects on its own). */
export interface OpenedManager {
  manager: ConnectionManager;
  /** Why the broker last dropped the connection: a failed setup only says "Channel ended". */
  lastDrop(): Error | undefined;
}

/** `debug` gets a note when a connection can't be batched (once per manager). */
export async function openManager(
  options: RmqTransportOptions,
  debug?: (message: string) => void,
): Promise<OpenedManager> {
  const rmq = await loadRmq();
  const manager = rmq.connect(rmqUrls(options), options.socketOptions);
  if (options.batchWrites !== false)
    batchManagerWrites(manager, () =>
      debug?.('RMQ: amqplib internals differ from those expected; socket writes are not batched'),
    );
  let drop: Error | undefined;
  manager.on('disconnect', ({ err }) => (drop = err));
  manager.on('connect', () => (drop = undefined));
  return { manager, lastDrop: () => drop };
}

/** A channel setup failure, with the broker's reason for closing the connection if it did. */
export function setupError(error: unknown, drop: Error | undefined): Error {
  const message = (error as Error)?.message ?? String(error);
  return new Error(`RMQ: could not set up the channel: ${drop ? drop.message : message}`, {
    cause: drop ?? error,
  });
}

export const queueOf = (options: RmqTransportOptions): string => options.queue ?? RMQ_DEFAULT_QUEUE;

/** The exchange `wildcards` and fanout route through: `exchange`, else the queue's name. */
export const exchangeOf = (options: RmqTransportOptions): string =>
  options.exchange ?? queueOf(options);

/** `noAssert`: the top-level option, else `queueOptions.noAssert`. */
export const noAssertOf = (options: RmqTransportOptions): boolean =>
  options.noAssert ?? options.queueOptions?.noAssert ?? false;

/** A value that isn't a number (NaN from an unset env var) gets the default. */
export function maxMessageSizeOf(options: RmqTransportOptions): number {
  const size = options.maxMessageSize;
  return size == null || Number.isNaN(size) ? RMQ_DEFAULT_MAX_MESSAGE_SIZE : size;
}

/** Longer than an AMQP short string holds (amqplib would throw deep inside a publish). */
export const isTooLong = (value: unknown): boolean =>
  typeof value === 'string' && Buffer.byteLength(value) > RMQ_MAX_SHORT_STRING_LENGTH;

/** A body as JSON, else the text. */
export function parseContent(content: Buffer): unknown {
  const text = content.toString();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The text @nestjs/microservices sends for a packet that is too long. */
export const packetTooLong = (length: number): string =>
  `The packet length (${length}) exceeds the maximum allowed length`;

/** The text @nestjs/microservices sends for an AMQP short string that is too long. */
export const shortStringTooLong = (field: string, length: number): string =>
  `The RMQ ${field} length (${length} bytes) exceeds the maximum allowed ${RMQ_MAX_SHORT_STRING_LENGTH} bytes`;

// Message properties AMQP encodes as short strings.
const SHORT_STRINGS = [
  'contentType',
  'contentEncoding',
  'correlationId',
  'replyTo',
  'expiration',
  'messageId',
  'type',
  'userId',
  'appId',
];

/** amqplib only throws on a longer short string deep inside the publish, so check first. */
export function assertShortStrings(options: PublishOptions, routingKey: string | undefined): void {
  const check = (field: string, value: unknown) => {
    if (isTooLong(value))
      throw new RangeError(shortStringTooLong(field, Buffer.byteLength(value as string)));
  };
  check('routing key', routingKey);
  for (const property of SHORT_STRINGS) check(`"${property}"`, options[property]);
  for (const [name, value] of Object.entries(options.headers ?? {}))
    if (value !== undefined) check('header name', name);
}
