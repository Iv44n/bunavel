import type { Codec, TextCodec } from '../interfaces/codec.interface';
import { jsonCodec } from './json-codec';
import type { ResolvedWire } from './resolve-wire';
import { WireOptionsError } from './wire-options.error';

// JSON strips a leading BOM, as the 'nest' wire's readers did (nats.js' msg.string()); a
// codec of its own gets every byte of the text.
const stripsBom = new TextDecoder();
const keepsBom = new TextDecoder('utf-8', { ignoreBOM: true });
const BOM = 0xfeff;

/**
 * The codec of a transport that carries text only (Redis pub/sub): a binary one
 * is refused when the transport is built.
 */
export function textCodec({ codec }: ResolvedWire, owner: string): TextCodec {
  if (codec.binary)
    throw new WireOptionsError(
      `${owner}: the codec "${codec.name}" is binary, and ${owner} carries text; use a text codec`,
    );

  return codec;
}

/**
 * Refuses, when a server or client is built, a codec its transport can't carry: a binary one
 * on Redis.
 */
export function checkCarrier(wire: ResolvedWire, transport: string): ResolvedWire {
  if (transport === 'REDIS') textCodec(wire, transport);

  return wire;
}

/**
 * A message body decoded with `codec`. JSON falls back to the body's text (another system's
 * plain-text message, read as the 'nest' wire reads it); any other codec throws instead, and
 * the message is dropped.
 */
export function decodeOrText(codec: Codec, bytes: Buffer): unknown {
  if (codec !== jsonCodec) return decodeBytes(codec, bytes);

  const text = bytes.toString();

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * An encoded message as a Buffer of its own: a binary codec's bytes are copied, so a codec
 * that reuses its buffer can't change a message queued while the connection is down.
 */
export const toBuffer = (encoded: string | Uint8Array): Buffer =>
  typeof encoded === 'string' ? Buffer.from(encoded) : Buffer.from(encoded);

/**
 * An encoded message with bytes of its own: a binary codec's are copied, for a client library
 * that keeps them past the call (nats.js until it flushes).
 */
export const ownBytes = (encoded: string | Uint8Array): string | Uint8Array =>
  typeof encoded === 'string' ? encoded : encoded.slice();

/** What a codec's messages are called in a warning: `JSON`, or the codec's name. */
export const codecLabel = (codec: Codec): string =>
  codec === jsonCodec ? 'JSON' : `"${codec.name}"`;

/** Decodes a message body that arrived as bytes: as they are for a binary codec, else as UTF-8. */
export function decodeBytes(codec: Codec, bytes: Uint8Array): unknown {
  if (codec.binary) return codec.decode(bytes);

  // A Buffer's own UTF-8 slice is the quicker read (it keeps a BOM, taken off below for JSON).
  if (Buffer.isBuffer(bytes)) {
    const text = bytes.toString();

    return codec.decode(codec === jsonCodec && text.charCodeAt(0) === BOM ? text.slice(1) : text);
  }

  return codec.decode((codec === jsonCodec ? stripsBom : keepsBom).decode(bytes));
}
