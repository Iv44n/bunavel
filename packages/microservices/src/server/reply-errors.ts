import type { Codec, TextCodec } from '../interfaces/codec.interface';
import { jsonCodec } from '../wire/json-codec';

/** Thrown by a transport's reply function when the connection is gone. */
export class ReplyClosedError extends Error {
  constructor() {
    super('The connection closed before the reply was written');
    this.name = 'ReplyClosedError';
  }
}

/**
 * Thrown by a transport's reply function when the packet can't be serialized (a BigInt, a
 * cycle): nothing was sent, and the server answers with an internal error instead.
 */
export class ReplySerializationError extends Error {
  constructor(cause: unknown) {
    super(`The reply can't be serialized: ${(cause as Error)?.message ?? String(cause)}`, {
      cause,
    });
    this.name = 'ReplySerializationError';
  }
}

/**
 * The reply encoded with `codec` (default JSON), throwing ReplySerializationError on what it
 * can't hold.
 */
export function serializeReply(packet: unknown, codec?: TextCodec): string;
export function serializeReply(packet: unknown, codec: Codec): string | Uint8Array;

export function serializeReply(packet: unknown, codec: Codec = jsonCodec): string | Uint8Array {
  try {
    return codec.encode(packet);
  } catch (error) {
    throw new ReplySerializationError(error);
  }
}
