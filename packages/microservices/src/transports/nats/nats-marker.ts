import type { Codec } from '../../interfaces/codec.interface';
import { jsonCodec } from '../../wire/json-codec';
import type { ResolvedWire } from '../../wire/resolve-wire';
import {
  CONTENT_TYPE_HEADER,
  markerHeaders,
  readMarker,
  WIRE_HEADER,
  type Reading,
} from '../../wire/wire-marker';
import { codecLabel, decodeBytes } from '../../wire/codec-io';
import type { NatsHeaders, NatsMsg, NatsPackage } from './nats-connection';

const NEST: Reading = { kind: 'nest', codec: jsonCodec };

/** A header's value, or undefined (nats.js answers an empty string for one it doesn't have). */
const header = (headers: NatsHeaders | undefined, key: string): string | undefined =>
  headers?.has(key) ? headers.get(key) : undefined;

/**
 * How to read a message: on the 'nest' wire as JSON, whatever it carries; on the native one
 * by its marker (unmarked: JSON, from a peer on the 'nest' wire).
 */
export function natsReading(wire: ResolvedWire, headers: NatsHeaders | undefined): Reading {
  if (wire.wire === 'nest') return NEST;
  return readMarker(
    header(headers, WIRE_HEADER),
    header(headers, CONTENT_TYPE_HEADER),
    wire.codec,
    'NATS',
  );
}

/**
 * `headers` with the native marker of `codec` added (made if there were none); as they are
 * when `codec` is undefined (a message of the 'nest' wire).
 */
export function markNats(
  nats: NatsPackage,
  headers: NatsHeaders | undefined,
  codec: Codec | undefined,
): NatsHeaders | undefined {
  if (!codec) return headers;
  const out = headers ?? nats.headers();
  for (const [key, value] of Object.entries(markerHeaders(codec))) out.set(key, value);
  return out;
}

/** The codec to mark a message of `wire` with: its own on the native wire, none on 'nest'. */
export const markOf = (wire: ResolvedWire): Codec | undefined =>
  wire.wire === 'native' ? wire.codec : undefined;

/**
 * A reply's value, read by its marker (without one it comes from a server on the 'nest' wire:
 * JSON), or the error its request fails with.
 */
export function readReply(wire: ResolvedWire, msg: NatsMsg): { value: unknown } | { error: Error } {
  const reading = natsReading(wire, msg.headers);
  if (reading.kind === 'refused') return { error: new Error(reading.reason) };
  try {
    return { value: decodeBytes(reading.codec, msg.data) };
  } catch (cause) {
    const what = codecLabel(reading.codec);
    return { error: new Error(`NATS: received a reply that is not ${what}`, { cause }) };
  }
}
