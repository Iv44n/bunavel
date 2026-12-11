/**
 * Settles subscription commands when their connection closes. A server error in subscriber
 * mode (e.g. NOPERM for a channel) makes Bun close the connection without ever settling
 * that command's promise, which would stall every later change.
 */
export class InflightCommands {
  private readonly rejecters = new Set<(error: Error) => void>();

  /** `command`, rejected by failAll() if the connection closes first. */
  untilClosed<T>(command: Promise<T>): Promise<T> {
    let fail!: (error: Error) => void;
    const closed = new Promise<never>((_, reject) => (fail = reject));

    this.rejecters.add(fail);

    return Promise.race([command, closed]).finally(() => this.rejecters.delete(fail));
  }

  failAll(error: Error): void {
    for (const fail of this.rejecters) fail(error);

    this.rejecters.clear();
  }
}
