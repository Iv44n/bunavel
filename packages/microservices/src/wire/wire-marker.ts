import type { Codec } from '../interfaces/codec.interface';
import { jsonCodec } from './json-codec';

/** The header that marks a message of the native wire, on transports with headers. */
export const WIRE_HEADER = 'bv-wire';
/** The native wire's version, the marker's value. */
export const WIRE_VERSION = '1';
/** The header naming a native message's codec, where the transport has no property for it (NATS). */
export const CONTENT_TYPE_HEADER = 'content-type';

/**
 * How to read a message, from its marker:
 * - `nest`: no marker, a message of the 'nest' wire, read as JSON and answered without one;
 * - `native`: marked, encoded with this side's codec;
 * - `refused`: marked, but its version or codec isn't this side's (`reason` says which).
 */
export type Reading =
  | { kind: 'nest'; codec: Codec }
  | { kind: 'native'; codec: Codec }
  | { kind: 'refused'; reason: string };

/** A message this side reads, and the codec it reads it with. */
export type Readable = Exclude<Reading, { kind: 'refused' }>;

const NEST: Reading = { kind: 'nest', codec: jsonCodec };

/**
 * Reads a message's marker (`version`, the WIRE_HEADER's value) and codec (`contentType`)
 * against this side's codec.
 */
export function readMarker(
  version: unknown,
  contentType: unknown,
  codec: Codec,
  owner: string,
): Reading {
  if (version === undefined || version === null) return NEST;

  if (String(version) !== WIRE_VERSION)
    return {
      kind: 'refused',
      reason: `${owner}: a message of native wire version ${String(version)}; this side speaks version ${WIRE_VERSION}`,
    };

  if (
    contentType !== undefined &&
    contentType !== null &&
    String(contentType) !== codec.contentType
  )
    return {
      kind: 'refused',
      reason: `${owner}: a message encoded as "${String(contentType)}"; this side's codec "${codec.name}" reads "${codec.contentType}"`,
    };

  return { kind: 'native', codec };
}

/** The marker headers a native message carries. */
export const markerHeaders = (codec: Codec): Record<string, string> => ({
  [WIRE_HEADER]: WIRE_VERSION,
  [CONTENT_TYPE_HEADER]: codec.contentType,
});

/**
 * The envelope key that marks a message of the native wire with the JSON codec on NATS and
 * RabbitMQ: their headers cost more per message than the key does, and with JSON the reply
 * needs no marker (a client of either wire reads it). Other codecs are marked in headers,
 * where their content type is told apart before the body is decoded.
 */
export const ENVELOPE_MARK = 'bv';

/** Whether `wire` marks its messages in the envelope (the native wire with JSON). */
export const marksEnvelope = (wire: { wire: string; codec: Codec }): boolean =>
  wire.wire === 'native' && wire.codec === jsonCodec;

/** The codec `wire` marks its messages with in headers: native with a codec other than JSON. */
export const headerMarkOf = (wire: { wire: string; codec: Codec }): Codec | undefined =>
  wire.wire === 'native' && wire.codec !== jsonCodec ? wire.codec : undefined;

/** `packet` with the envelope marker. */
export const markEnvelope = <T extends object>(packet: T): T & { bv: 1 } => ({
  ...packet,
  [ENVELOPE_MARK]: 1 as const,
});

/**
 * How a decoded message was read, its envelope marker taken off: on a native server, a
 * message of the 'nest' format with the marker is from a native client with the JSON codec.
 */
export function readEnvelope(wire: { wire: string }, reading: Readable, value: unknown): Readable {
  if (wire.wire !== 'native' || reading.kind !== 'nest') return reading;

  return takeEnvelopeMark(value) ? { kind: 'native', codec: reading.codec } : reading;
}

/** Whether a decoded message carries the envelope marker; it is taken off (in place). */
function takeEnvelopeMark(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;

  const record = value as Record<string, unknown>;

  if (record[ENVELOPE_MARK] !== 1) return false;

  delete record[ENVELOPE_MARK];

  return true;
}
