/**
 * Turns messages into what goes on the native wire and back. A codec encodes whole envelopes
 * (a request's id, pattern and data, a reply's id, response, error and end flag...), not just
 * the payloads in them. Both ends of a connection must use the same one. NATS and RabbitMQ
 * send its `contentType` with each message, and TCP in the hello that opens a connection, so
 * a peer with another codec answers with an error; elsewhere it can't read the messages and
 * drops them.
 *
 * A text codec (`binary: false`) encodes to a string and decodes the string its peer encoded;
 * a binary codec (`binary: true`) does the same with bytes. Redis carries text and
 * refuses a binary codec when the server or client is built; Kafka takes JSON only for now.
 * `encode()` may return a view of a buffer it reuses: the transports copy bytes they queue.
 *
 * Plain objects and classes with static members both work.
 */
export type Codec = TextCodec | BinaryCodec;

interface CodecBase {
  /** Short, stable name, such as `'json'`. */
  readonly name: string;
  /** MIME type, such as `'application/json'`: sent on NATS, RabbitMQ and TCP. */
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
