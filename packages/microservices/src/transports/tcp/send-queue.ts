import type { Socket } from 'bun';

/** Compact the chunk queue once this many chunks were sent from its front. */
const COMPACT_AFTER = 1024;

/**
 * The bytes a socket hasn't taken yet, as a queue of chunks sent from an offset when the
 * socket drains and never joined again, so a slow reader costs memory in proportion to what's
 * queued, not more.
 */
export class SendQueue {
  private queue: Uint8Array[] = [];
  private head = 0;
  private offset = 0;
  /** Bytes queued and not yet taken by the socket. */
  bytes = 0;

  constructor(
    private readonly socket: Socket<unknown>,
    /** The socket took some bytes. */
    private readonly onSent: () => void,
    /** The socket failed (closed). */
    private readonly onClosed: () => void,
  ) {}

  push(bytes: Uint8Array): void {
    this.queue.push(bytes);
    this.bytes += bytes.length;
  }

  clear(): void {
    this.queue = [];
    this.head = this.offset = this.bytes = 0;
  }

  /** Writes queued chunks, in order, until the socket stops taking them. */
  send(): void {
    while (this.head < this.queue.length) {
      const chunk = this.queue[this.head]!;
      const rest = this.offset === 0 ? chunk : chunk.subarray(this.offset);
      const wrote = this.socket.write(rest);

      if (wrote < 0) return this.onClosed();

      if (wrote > 0) this.onSent();

      this.bytes -= Math.max(wrote, 0);

      if (wrote < rest.length) {
        this.offset += wrote;
        break;
      }

      this.queue[this.head++] = undefined as never;
      this.offset = 0;
    }

    if (this.head === this.queue.length) {
      this.queue = [];
      this.head = 0;
    } else if (this.head >= COMPACT_AFTER) {
      this.queue = this.queue.slice(this.head);
      this.head = 0;
    }
  }
}
