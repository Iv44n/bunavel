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
