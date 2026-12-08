/**
 * Turns messages into what goes on the native wire and back. A codec encodes whole envelopes
 * (a request's id, pattern and data, a reply's id, response, error and end flag...), not just
 * the payloads in them. Both ends of a connection must use the same one; `name` and
 * `contentType` let a peer tell which it got.
 *
 * A text codec (`binary: false`) encodes to a string and decodes the string its peer encoded;
 * a binary codec (`binary: true`) does the same with bytes. Where a transport can only carry
 * text, it refuses a binary codec when the server or client is built, or carries it as
 * base64; its documentation says which.
 *
 * Plain objects and classes with static members both work.
 */
export type Codec = TextCodec | BinaryCodec;

interface CodecBase {
  /** Short, stable name, such as `'json'`. */
  readonly name: string;
  /** MIME type, sent where the transport has a place for one, such as `'application/json'`. */
  readonly contentType: string;
}

/** A codec that encodes to text. */
export interface TextCodec extends CodecBase {
  readonly binary: false;
  encode(value: unknown): string;
  decode(data: string): unknown;
}

/** A codec that encodes to bytes. */
export interface BinaryCodec extends CodecBase {
  readonly binary: true;
  encode(value: unknown): Uint8Array;
  decode(data: Uint8Array): unknown;
}
