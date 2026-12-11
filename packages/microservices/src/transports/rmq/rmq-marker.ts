import type { Codec } from '../../interfaces/codec.interface';
import { codecLabel, decodeOrText } from '../../wire/codec-io';
import { jsonCodec } from '../../wire/json-codec';
import type { ResolvedWire } from '../../wire/resolve-wire';
import type { AmqpMessage, PublishOptions } from './rmq-package';
import {
  headerMarkOf,
  readMarker,
  WIRE_HEADER,
  WIRE_VERSION,
  type Readable,
  type Reading,
} from '../../wire/wire-marker';

const NEST: Reading = { kind: 'nest', codec: jsonCodec };

/** The AMQP properties a message's marker is read from. */
interface MarkedProperties {
  headers?: Record<string, unknown>;
  contentType?: unknown;
}

/**
 * How to read a message: on the 'nest' wire as JSON, whatever it carries; on the native one
 * by its marker, the `bv-wire` header and the `contentType` property (unmarked: JSON, from a
 * peer on the 'nest' wire).
 */
export function rmqReading(wire: ResolvedWire, properties: MarkedProperties | undefined): Reading {
  if (wire.wire === 'nest') return NEST;

  return readMarker(properties?.headers?.[WIRE_HEADER], properties?.contentType, wire.codec, 'RMQ');
}

/**
 * The codec to mark a message of `wire` with in its properties: on the native wire with a
 * codec other than JSON (with JSON the envelope carries the marker), none on 'nest'.
 */
export const markOf = (wire: ResolvedWire): Codec | undefined => headerMarkOf(wire);

/**
 * The codec to mark a reply with, read as its request was: a native one's, unless JSON (a
 * client of either wire reads JSON unmarked).
 */
export const replyMarkOf = (reading: Readable): Codec | undefined =>
  reading.kind === 'native' && reading.codec !== jsonCodec ? reading.codec : undefined;

/**
 * Publish options with the native marker of `codec`: the `bv-wire` header (over `headers`)
 * and the codec's `contentType`. As they are when `codec` is undefined.
 */
export function markRmq(options: PublishOptions, codec: Codec | undefined): PublishOptions {
  if (!codec) return options;

  return {
    ...options,
    headers: { ...options.headers, [WIRE_HEADER]: WIRE_VERSION },
    contentType: codec.contentType,
  };
}

/**
 * A reply's value, read by its marker (without one it comes from a server on the 'nest' wire:
 * JSON), or the error its request fails with.
 */
export function readReply(
  wire: ResolvedWire,
  message: AmqpMessage,
): { value: unknown } | { error: Error } {
  const reading = rmqReading(wire, message.properties);

  if (reading.kind === 'refused') return { error: new Error(reading.reason) };

  try {
    return { value: decodeOrText(reading.codec, message.content) };
  } catch (cause) {
    const what = codecLabel(reading.codec);

    return { error: new Error(`RMQ: received a reply that is not ${what}`, { cause }) };
  }
}
