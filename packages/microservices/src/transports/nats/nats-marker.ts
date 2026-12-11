import type { Codec } from '../../interfaces/codec.interface';
import { jsonCodec } from '../../wire/json-codec';
import type { ResolvedWire } from '../../wire/resolve-wire';
import {
  CONTENT_TYPE_HEADER,
  markerHeaders,
  readMarker,
  headerMarkOf,
  WIRE_HEADER,
  type Reading,
} from '../../wire/wire-marker';
import { codecLabel, decodeBytes } from '../../wire/codec-io';
import type { NatsHeaders, NatsMsg, NatsPackage } from './nats-connection';

const NEST: Reading = { kind: 'nest', codec: jsonCodec };

/** A header's value, or undefined (nats.js answers an empty string for one it doesn't have). */
const header = (headers: NatsHeaders | undefined, key: string): string | undefined =>
  headers?.has(key) ? headers.get(key) : undefined;

/** nats.js' message internals, read for a quicker look at the headers when they are there. */
interface RawMsg {
  _msg?: { hdr?: number };
  _rdata?: Uint8Array;
}

/**
 * How to read a message: on the 'nest' wire as JSON, whatever it carries; on the native one
 * by its marker (unmarked: JSON, from a peer on the 'nest' wire). A message whose headers are
 * exactly the marker of this side's codec, byte for byte, is native without parsing them.
 */
export function natsReading(wire: ResolvedWire, msg: NatsMsg): Reading {
  if (wire.wire === 'nest') return NEST;

  const raw = msg as unknown as RawMsg;
  const hdr = raw._msg?.hdr;

  if (hdr === -1) return NEST;

  const mine = encodedMarkers.get(wire.codec);

  if (mine && hdr === mine.length && raw._rdata && sameBytes(raw._rdata, mine))
    return { kind: 'native', codec: wire.codec };

  const headers = msg.headers;

  return readMarker(
    header(headers, WIRE_HEADER),
    header(headers, CONTENT_TYPE_HEADER),
    wire.codec,
    'NATS',
  );
}

/** Whether `bytes` starts with `prefix`. */
function sameBytes(bytes: Uint8Array, prefix: Uint8Array): boolean {
  for (let i = 0; i < prefix.length; i++) if (bytes[i] !== prefix[i]) return false;

  return true;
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

  if (!headers) return markerOnly(nats, codec);

  for (const [key, value] of Object.entries(markerHeaders(codec))) headers.set(key, value);

  return headers;
}

/**
 * The marker alone, per codec: built and encoded once, shared by every message that has no
 * other header.
 */
const markers = new WeakMap<Codec, NatsHeaders>();
/** Their encoding, as messages carry it. */
const encodedMarkers = new WeakMap<Codec, Uint8Array>();

function markerOnly(nats: NatsPackage, codec: Codec): NatsHeaders {
  let headers = markers.get(codec);

  if (headers) return headers;

  headers = nats.headers();

  for (const [key, value] of Object.entries(markerHeaders(codec))) headers.set(key, value);

  // nats.js encodes a message's headers on every publish: these never change, so once.
  const shared = headers as NatsHeaders & { encode(): Uint8Array };
  const encoded = shared.encode();

  shared.encode = () => encoded;
  encodedMarkers.set(codec, encoded);
  // Shared, so not to be changed: a caller adding headers gets its own instance (above).
  markers.set(codec, Object.freeze(shared));

  return shared;
}

/**
 * The codec to mark a message of `wire` with in headers: on the native wire with a codec other
 * than JSON (with JSON the envelope carries the marker), none on 'nest'.
 */
export const markOf = (wire: ResolvedWire): Codec | undefined => headerMarkOf(wire);

/**
 * A reply's value, read by its marker (without one it comes from a server on the 'nest' wire:
 * JSON), or the error its request fails with.
 */
export function readReply(wire: ResolvedWire, msg: NatsMsg): { value: unknown } | { error: Error } {
  const reading = natsReading(wire, msg);

  if (reading.kind === 'refused') return { error: new Error(reading.reason) };

  try {
    return { value: decodeBytes(reading.codec, msg.data) };
  } catch (cause) {
    const what = codecLabel(reading.codec);

    return { error: new Error(`NATS: received a reply that is not ${what}`, { cause }) };
  }
}
