import type { Socket } from 'bun';
import { encodeCommand, RespError, type RespValue } from './resp-reader';

/** What a command waits for: `+OK`/PONG (AUTH, SELECT, PING), or one pattern's confirmation. */
export type ReplyKind = 'reply' | 'psubscribe' | 'punsubscribe';

interface Expected {
  kind: ReplyKind;
  resolve(): void;
  reject(error: Error): void;
}

/**
 * The commands a subscriber connection sent and the replies they wait for, in order, and
 * the bytes Bun's socket hasn't taken yet (its write() takes what it can; flush() on drain
 * sends the rest).
 */
export class RespCommands {
  private expected: Expected[] = [];
  private unsent: Uint8Array[] = [];

  /**
   * Send `args` on `socket`; resolves once `count` replies (or confirmations) of `kind`
   * arrived. With no answer within `timeout` ms, `onTimeout` is called (it drops the
   * connection, which fails the command).
   */
  send(
    socket: Socket<undefined>,
    args: string[],
    count: number,
    kind: ReplyKind,
    timeout: number,
    onTimeout: (reason: string) => void,
  ): Promise<void> {
    const done = Array.from(
      { length: count },
      () => new Promise<void>((resolve, reject) => this.expected.push({ kind, resolve, reject })),
    );

    this.unsent.push(encodeCommand(args));
    this.flush(socket);
    const timer = setTimeout(
      () => onTimeout(`no answer to ${args[0]} within ${timeout}ms`),
      timeout,
    );

    timer.unref?.();

    return Promise.all(done)
      .then(() => {})
      .finally(() => clearTimeout(timer));
  }

  flush(socket: Socket<undefined>): void {
    while (this.unsent.length > 0) {
      const chunk = this.unsent[0]!;
      const written = socket.write(chunk);

      if (written < chunk.length) {
        this.unsent[0] = chunk.subarray(Math.max(written, 0));

        return;
      }

      this.unsent.shift();
    }
  }

  /** A confirmation of a (P)SUBSCRIBE or (P)UNSUBSCRIBE. */
  confirmed(kind: 'psubscribe' | 'punsubscribe'): void {
    const at = this.expected.findIndex((e) => e.kind === kind);

    if (at !== -1) this.expected.splice(at, 1)[0]!.resolve();
  }

  /**
   * Any other reply. An error answers the oldest command; anything else the oldest plain
   * one (a PONG can come while a PSUBSCRIBE still waits for its confirmations).
   */
  replied(value: RespValue): void {
    const at = value instanceof RespError ? 0 : this.expected.findIndex((e) => e.kind === 'reply');
    const next = at === -1 ? undefined : this.expected.splice(at, 1)[0];

    if (!next) return;

    if (value instanceof RespError) next.reject(new Error(value.message));
    else next.resolve();
  }

  /** The connection is gone: every command waiting fails, nothing more is sent. */
  failAll(error: Error): void {
    const pending = this.expected;

    this.expected = [];
    this.unsent = [];

    for (const e of pending) e.reject(error);
  }
}
