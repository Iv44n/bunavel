import type { Socket } from 'bun';

/** The TCP transport's context (Nest's `TcpContext`): the connection a message came over. */
export class TcpContext {
  constructor(
    private readonly socket: Socket<unknown>,
    private readonly pattern: string,
  ) {}

  /** Bun's socket for the connection. Writing to it yourself would corrupt the framing. */
  getSocketRef(): Socket<unknown> {
    return this.socket;
  }

  getPattern(): string {
    return this.pattern;
  }

  /** The peer's IP address. */
  get remoteAddress(): string {
    return this.socket.remoteAddress;
  }
}
