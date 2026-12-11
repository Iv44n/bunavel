import type { Codec } from '../../interfaces/codec.interface';
import { jsonCodec } from '../../wire/json-codec';
import type { ResolvedWire } from '../../wire/resolve-wire';
import {
  CONTENT_TYPE_HEADER,
  readMarker,
  WIRE_HEADER,
  WIRE_VERSION,
  type Reading,
} from '../../wire/wire-marker';
import type { RawHeaderValue } from './kafka-parser';

const NEST: Reading = { kind: 'nest', codec: jsonCodec };

/** A raw header's (first) value as text. */
const text = (value: RawHeaderValue | undefined): string | undefined => {
  const first = Array.isArray(value) ? value[0] : value;

  return first === null || first === undefined ? undefined : first.toString();
};

/**
 * How to read a record: on the 'nest' wire as before (JSON objects and arrays parsed, other
 * text a string), whatever it carries; on the native one by its marker, the `bv-wire` and
 * `content-type` headers (unmarked: as on the 'nest' wire, so a topic's older records and
 * other producers' stay readable).
 */
export function kafkaReading(wire: ResolvedWire, raw: Record<string, RawHeaderValue>): Reading {
  if (wire.wire === 'nest') return NEST;

  // Raw bytes: the content type is the sender's own, not a codec's.
  const contentType = isBytesRecord(raw) ? undefined : text(raw[CONTENT_TYPE_HEADER]);

  return readMarker(text(raw[WIRE_HEADER]), contentType, wire.codec, 'KAFKA');
}

/**
 * The header of a native record whose value is bytes (a Buffer or Uint8Array) sent as they
 * are, not through the codec: read back as a Buffer, its content-type header left the sender's.
 */
export const BYTES_HEADER = 'bv-bytes';
/** The content type of a bytes record that came without one of its own. */
export const OCTET_STREAM = 'application/octet-stream';

/** A value sent as its own bytes on the native wire. */
export const isBytes = (value: unknown): value is Uint8Array => value instanceof Uint8Array;

/** Whether a received native record's value is raw bytes. */
export const isBytesRecord = (raw: Record<string, RawHeaderValue>): boolean =>
  text(raw[BYTES_HEADER]) === '1';

/** The marker headers of a native record whose value is raw bytes. */
export const bytesMarkerHeaders = (): Record<string, Buffer> => ({
  [WIRE_HEADER]: Buffer.from(WIRE_VERSION),
  [BYTES_HEADER]: Buffer.from('1'),
});

/** The header of a native request's credit (items of a streamed reply before more). */
export const CREDIT_HEADER = 'bv-credit';
/** The header of a paced stream's first reply: where its client sends credit (`flow`). */
export const FLOW_HEADER = 'bv-flow';

/** The codec to mark a record of `wire` with: its own on the native wire, none on 'nest'. */
export const markOf = (wire: ResolvedWire): Codec | undefined =>
  wire.wire === 'native' ? wire.codec : undefined;

/** The marker headers of a native record encoded with `codec`. */
export const markerHeaders = (codec: Codec): Record<string, Buffer> => ({
  [WIRE_HEADER]: Buffer.from(WIRE_VERSION),
  [CONTENT_TYPE_HEADER]: Buffer.from(codec.contentType),
});

/**
 * A value encoded with `codec`, as a record's value: exactly what it was on the way back
 * (`42` stays a number, `"[1]"` a string). null and undefined are a null value.
 */
export function encodeValue(codec: Codec, value: unknown): Buffer | null {
  if (value === undefined || value === null) return null;

  const encoded = codec.encode(value);

  return typeof encoded === 'string' ? Buffer.from(encoded) : Buffer.from(encoded);
}
