import type { Socket } from 'bun';
import { DEFAULT_HIGH_WATER_MARK, DEFAULT_MAX_SEND_BUFFER } from '../../microservices.constants';

const encoder = new TextEncoder();
/** Compact the chunk queue once this many chunks were sent from its front. */
const COMPACT_AFTER = 1024;

export interface SocketWriterOptions {
  /** Bytes buffered for the peer beyond which the connection is dropped. 0: no limit. */
  maxSendBuffer?: number;
  /** Bytes buffered beyond which the writer is backlogged. */
  highWaterMark?: number;
  /** The buffer passed maxSendBuffer: the writer is closed; drop the connection. */
  onOverflow?: (bytes: number) => void;
  /** The writer stopped being backlogged. */
  onWritable?: () => void;
}

/** The connection closed with bytes still queued for it. */
export class WriterClosedError extends Error {
  constructor() {
    super('The connection closed before everything queued was sent');
    this.name = 'WriterClosedError';
  }
}

interface Waiter {
  resolve: () => void;
  reject: (error: Error) => void;
}

/**
 * Buffered writes to a Bun socket. `Bun.Socket.write()` doesn't buffer: it returns how many
 * bytes the socket took, and the rest is ours to send on `drain`. Frames written in one tick
 * are joined and written at once (Bun's docs advise against many small writes). What the
 * socket doesn't take waits in a queue of chunks, sent from an offset on drain and never
 * joined again, so a slow reader costs memory in proportion to what's queued, not more.
 *
 * Past `highWaterMark` the writer is `backlogged`: callers wait on `writable()` (streamed
 * replies pause) and the server stops reading the connection. Past `maxSendBuffer` the
 * connection is dropped, as Nest's `maxSendBufferSize` does.
 */
export class SocketWriter {
  private pending: string[] = [];
  /** Characters in `pending`: at least as many bytes. */
  private pendingChars = 0;
  private scheduled = false;
  private queue: Uint8Array[] = [];
  private head = 0;
  private offset = 0;
  private queuedBytes = 0;
  private flushWaiters: Waiter[] = [];
  private writableWaiters: Array<() => void> = [];
  private closed = false;
  private lastSent = 0;
  private lostUnsent = false;
  private wasBacklogged = false;
  private readonly maxSendBuffer: number;
  private readonly highWaterMark: number;

  constructor(
    private readonly socket: Socket<unknown>,
    private readonly options: SocketWriterOptions = {},
  ) {
    this.maxSendBuffer = options.maxSendBuffer ?? DEFAULT_MAX_SEND_BUFFER;
    this.highWaterMark = options.highWaterMark ?? DEFAULT_HIGH_WATER_MARK;
  }

  /** When the socket last took bytes (Date.now()): the peer was making progress. */
  get lastSentAt(): number {
    return this.lastSent;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** Bytes (at least) queued and not yet taken by the socket. */
  get buffered(): number {
    return this.queuedBytes + this.pendingChars;
  }

  /** More is queued than the high-water mark: wait for writable() before writing more. */
  get backlogged(): boolean {
    return !this.closed && this.buffered > this.highWaterMark;
  }

  /** Queue a frame. Returns false when the writer is closed (or just closed on overflow). */
  write(frame: string): boolean {
    if (this.closed) return false;
    this.pending.push(frame);
    this.pendingChars += frame.length;
    if (this.maxSendBuffer > 0 && this.buffered > this.maxSendBuffer) {
      const bytes = this.buffered;
      this.close();
      this.options.onOverflow?.(bytes);
      return false;
    }
    if (this.buffered > this.highWaterMark) this.wasBacklogged = true;
    if (!this.scheduled) {
      this.scheduled = true;
      queueMicrotask(() => this.flush());
    }
    return true;
  }

  /** Resolves once the writer isn't backlogged (or is closed). */
  writable(): Promise<void> {
    if (!this.backlogged) return Promise.resolve();
    this.wasBacklogged = true;
    return new Promise((resolve) => this.writableWaiters.push(resolve));
  }

  /**
   * Resolves when every queued frame was handed to the socket. Rejects with
   * WriterClosedError when the connection closes first with something still queued.
   */
  flushed(): Promise<void> {
    if (this.closed)
      return this.lostUnsent ? Promise.reject(new WriterClosedError()) : Promise.resolve();
    if (!this.scheduled && this.queuedBytes === 0) return Promise.resolve();
    return new Promise((resolve, reject) => this.flushWaiters.push({ resolve, reject }));
  }

  /** The socket can take more (Bun's `drain` handler). */
  drain(): void {
    if (this.closed) return;
    this.sendQueued();
    if (this.queuedBytes === 0 && this.pending.length > 0 && !this.scheduled) this.flush();
    this.settle();
  }

  /** The socket closed: drop what's queued, fail flushed() waiters with data still queued. */
  close(): void {
    if (this.closed) return;
    const unsent = this.queuedBytes > 0 || this.pending.length > 0;
    this.lostUnsent = unsent;
    this.closed = true;
    this.pending = [];
    this.pendingChars = 0;
    this.queue = [];
    this.head = this.offset = this.queuedBytes = 0;
    const error = new WriterClosedError();
    for (const w of this.flushWaiters.splice(0))
      if (unsent) w.reject(error);
      else w.resolve();
    for (const wake of this.writableWaiters.splice(0)) wake();
  }

  private flush(): void {
    this.scheduled = false;
    if (this.closed) return;
    if (this.pending.length > 0) {
      const text = this.pending.length === 1 ? this.pending[0]! : this.pending.join('');
      this.pending = [];
      this.pendingChars = 0;
      const bytes = encoder.encode(text);
      if (this.queuedBytes > 0) this.enqueue(bytes);
      else this.send(bytes);
    }
    this.settle();
  }

  private send(bytes: Uint8Array): void {
    const wrote = this.socket.write(bytes);
    if (wrote < 0) return this.close();
    if (wrote > 0) this.lastSent = Date.now();
    if (wrote < bytes.length) this.enqueue(wrote === 0 ? bytes : bytes.subarray(wrote));
  }

  private enqueue(bytes: Uint8Array): void {
    this.queue.push(bytes);
    this.queuedBytes += bytes.length;
  }

  /** Writes queued chunks, in order, until the socket stops taking them. */
  private sendQueued(): void {
    while (this.head < this.queue.length) {
      const chunk = this.queue[this.head]!;
      const rest = this.offset === 0 ? chunk : chunk.subarray(this.offset);
      const wrote = this.socket.write(rest);
      if (wrote < 0) return this.close();
      if (wrote > 0) this.lastSent = Date.now();
      this.queuedBytes -= Math.max(wrote, 0);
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

  /** Wake whoever waits for the backlog to clear, or for everything to be sent. */
  private settle(): void {
    if (this.closed) return;
    if (this.backlogged) this.wasBacklogged = true;
    else {
      for (const wake of this.writableWaiters.splice(0)) wake();
      if (this.wasBacklogged) {
        this.wasBacklogged = false;
        this.options.onWritable?.();
      }
    }
    if (!this.scheduled && this.queuedBytes === 0)
      for (const w of this.flushWaiters.splice(0)) w.resolve();
  }
}
