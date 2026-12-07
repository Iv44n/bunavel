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

/** JSON.stringify, throwing ReplySerializationError on what JSON can't hold. */
export function serializeReply(packet: unknown): string {
  try {
    return JSON.stringify(packet);
  } catch (error) {
    throw new ReplySerializationError(error);
  }
}
