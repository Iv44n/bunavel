import { RpcConnectionError } from '../../exceptions/client.errors';
import { isTooLong, shortStringTooLong } from './rmq-connection';
import type { PublishOptions } from './rmq-package';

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
// Message properties AMQP encodes as one unsigned byte.
const OCTETS = ['priority', 'deliveryMode'];

/** An RmqRecord option (or client option) amqplib can't encode: the caller's mistake. */
export class RmqOptionTypeError extends TypeError {
  override name = 'TypeError';
}

const wrongType = (field: string, expected: string) =>
  new RmqOptionTypeError(`The RMQ "${field}" option must be ${expected}`);

/**
 * Checks what amqplib would fail to encode. It throws deep inside the publish, where
 * amqp-connection-manager loses the error and the publish never settles, so this runs first:
 * a too-long short string is a RangeError, a value of the wrong type a TypeError, and
 * nothing is sent.
 */
export function assertPublishOptions(
  options: PublishOptions,
  routingKey: string | undefined,
): void {
  const check = (field: string, value: unknown) => {
    if (isTooLong(value))
      throw new RangeError(shortStringTooLong(field, Buffer.byteLength(value as string)));
  };

  check('routing key', routingKey);

  for (const property of SHORT_STRINGS) {
    const value = options[property];

    // amqplib turns `expiration` into its string (and fails on null).
    if (property === 'expiration') {
      if (value === undefined) continue;

      if (typeof value !== 'string' && typeof value !== 'number')
        throw wrongType(property, 'a string or a number');
    } else if (value == null) continue;
    else if (typeof value !== 'string') throw wrongType(property, 'a string');

    check(`"${property}"`, value);
  }

  for (const property of OCTETS) {
    const value = options[property];

    if (value == null || (property === 'deliveryMode' && typeof value === 'boolean')) continue;

    if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 255)
      throw wrongType(property, 'an integer from 0 to 255');
  }

  const timestamp = options.timestamp;

  if (timestamp != null && (!Number.isSafeInteger(timestamp) || (timestamp as number) < 0))
    throw wrongType('timestamp', 'a non-negative integer');

  const headers = options.headers;

  if (headers == null) return;

  if (typeof headers !== 'object') throw wrongType('headers', 'an object');

  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;

    check('header name', name);
    assertTableValue(`headers.${name}`, value, 0, false);
  }
}

/** A value amqplib's field-table encoder takes (it throws on the rest). */
function assertTableValue(path: string, value: unknown, depth: number, inArray: boolean): void {
  if (depth > 32) throw wrongType(path, 'nested less deeply (and not circular)');

  switch (typeof value) {
    case 'string':
    case 'number':
    case 'boolean':
      return;
    case 'undefined':
      // A table skips it; an array can't hold it.
      if (inArray) throw wrongType(path, 'defined (an array item)');

      return;

    case 'object': {
      // null, a Buffer, or an explicitly typed `{ '!': type, value }`: encoded as they are.
      if (value === null || Buffer.isBuffer(value) || Object.hasOwn(value, '!')) return;

      const array = Array.isArray(value);

      for (const [key, item] of Object.entries(value)) {
        if (!array && item !== undefined && isTooLong(key))
          throw new RangeError(shortStringTooLong('header name', Buffer.byteLength(key)));

        assertTableValue(`${path}.${key}`, item, depth + 1, array);
      }

      return;
    }

    default:
      throw wrongType(path, 'a string, number, boolean, null, Buffer, array or object');
  }
}

/** What a guarded channel's publish threw, by message body, for an unconfirmed channel. */
const thrown = new WeakMap<Buffer, Error>();
const GUARDED = Symbol('bunavel.rmq.guarded');

type Publishes = Record<'publish' | 'sendToQueue', (...args: unknown[]) => boolean> & {
  [GUARDED]?: true;
};

/**
 * What assertPublishOptions can't check cheaply (a header table too large to encode, an
 * explicit type amqplib refuses) still makes amqplib throw inside the channel wrapper's
 * publish loop, which loses the error. So the channel's publish methods catch it: a confirm
 * channel hands it to the publish's callback, which fails the publish; an unconfirmed one
 * keeps it for publishFailure(). Nothing was written: amqplib encodes before it writes.
 */
export function guardPublishes(channel: object): void {
  const ch = channel as Publishes;

  if (ch[GUARDED]) return;

  for (const [method, at] of [
    ['publish', 2],
    ['sendToQueue', 1],
  ] as const) {
    const original = ch[method];

    if (typeof original !== 'function') return;

    ch[method] = function guarded(this: unknown, ...args: unknown[]) {
      try {
        return original.apply(this, args);
      } catch (cause) {
        const error = new RmqOptionTypeError(
          `The RMQ message can't be encoded: ${(cause as Error)?.message ?? String(cause)}`,
          { cause },
        );
        const callback = args[at + 2];

        if (typeof callback === 'function') callback(error);
        else if (Buffer.isBuffer(args[at])) thrown.set(args[at], error);

        return true;
      }
    };
  }

  ch[GUARDED] = true;
}

/** Settles a channel wrapper's publish of `content`, failing it if the channel threw. */
export async function publishFailure<T>(published: Promise<T>, content: Buffer): Promise<T> {
  const result = await published;
  const error = thrown.get(content);

  if (error) {
    thrown.delete(content);
    throw error;
  }

  return result;
}

// A RangeError or RmqOptionTypeError (an option amqplib can't encode) is the caller's mistake.
export const connectionError = (what: string, error: unknown) =>
  error instanceof RpcConnectionError ||
  error instanceof RangeError ||
  error instanceof RmqOptionTypeError
    ? error
    : new RpcConnectionError(`${what}: ${(error as Error)?.message ?? String(error)}`, {
        cause: error,
      });
