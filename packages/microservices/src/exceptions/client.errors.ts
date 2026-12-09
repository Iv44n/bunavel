/** A `send()` got no complete reply within its timeout. */
export class RpcTimeoutError extends Error {
  constructor(
    readonly pattern: string,
    readonly timeout: number,
    /** What the transport makes of the silence, if anything (a server on another wire). */
    hint?: string,
  ) {
    super(`No reply to "${pattern}" within ${timeout}ms${hint ? `; ${hint}` : ''}`);
    this.name = 'RpcTimeoutError';
  }
}

/** The client could not reach the server, or lost the connection with requests in flight. */
export class RpcConnectionError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'RpcConnectionError';
  }
}
