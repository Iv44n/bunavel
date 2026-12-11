import type { Socket } from 'bun';
import type { SocketWriterOptions } from '../../interfaces/socket-writer-options.interface';
import { DEFAULT_HIGH_WATER_MARK, DEFAULT_MAX_SEND_BUFFER } from '../../microservices.constants';
import { SendQueue } from './send-queue';
import { utf8Remainder } from './utf8-remainder';
import { WriterClosedError } from './writer-closed.error';

const encoder = new TextEncoder();
/**
 * Longest a frame written with `more` is held for the end of the turn, in ms. Also how
 * recent the previous one must be for a frame to be held at all: the first item of a
 * stream, or one from a producer slower than this, goes out on the microtask.
 */
const MAX_HOLD_MS = 1;

/**
 * A frame (not a stream item) this long, written while nothing waits, goes out at once: one
 * more write costs less than holding the peer's work behind ours until the microtask.
 */
export const WRITE_THROUGH = 16 * 1024;

type Waiter = Pick<PromiseWithResolvers<void>, 'resolve' | 'reject'>;

/**
 * Buffered writes to a Bun socket. `Bun.Socket.write()` doesn't buffer: it returns how many
 * bytes the socket took, and the rest is ours to send on `drain`. Frames written in one tick
 * are joined and written at once (Bun's docs advise against many small writes), except the
 * first if it has `WRITE_THROUGH` characters (or bytes) or more and no `more`, sent as it
 * comes. Text frames go as strings: the socket encodes them as UTF-8, so a frame costs no copy
 * of ours unless the socket takes only part of it. Byte frames (the native wire's) go as they
 * are. What the socket doesn't take waits in a SendQueue.
 *
 * Frames written with `more` (a streamed reply's items) that follow one another closely
 * wait for the end of the event loop's turn instead of the current microtask, so a stream
 * goes out in a few large writes rather than one per item. They wait 1 ms at most, so a
 * producer that keeps the event loop busy (CPU work per item) still sends as it goes, and
 * past `highWaterMark` they are flushed at once.
 *
 * Past `highWaterMark` the writer is `backlogged`: callers wait on `writable()` (streamed
 * replies pause) and the server stops reading the connection. Past `maxSendBuffer` the
 * connection is dropped.
 */
export class SocketWriter {
  private pending: Array<string | Uint8Array> = [];
  /** Characters (of text) and bytes in `pending`: at least as many bytes. */
  private pendingChars = 0;
  /** A flush is queued on a microtask. */
  private scheduled = false;
  /** A flush is queued for the end of the event loop's turn (frames written with `more`). */
  private turn: ReturnType<typeof setImmediate> | undefined;
  /** When the end-of-turn flush was queued (performance.now()). */
  private heldSince = 0;
  /** When a frame was last written with `more` (performance.now()). */
  private lastMore = -Infinity;
  private readonly queue: SendQueue;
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
    this.queue = new SendQueue(
      socket,
      () => (this.lastSent = Date.now()),
      () => this.close(),
    );
  }

  private get queuedBytes(): number {
    return this.queue.bytes;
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

  /**
   * Queue a frame. With `more` (more frames follow soon, as a stream's items do) it may wait
   * for the end of the event loop's turn to be joined with them; without, it goes out on a
   * microtask, with whatever waits. A frame of WRITE_THROUGH characters or more, without
   * `more`, written while nothing waits goes out at once. Returns false when the writer is
   * closed (or just closed on overflow). A byte frame is the writer's from then on: not
   * copied, so not to be changed.
   */
  write(frame: string | Uint8Array, more = false): boolean {
    if (this.closed || this.overflows(frame.length)) return false;

    if (!more && frame.length >= WRITE_THROUGH && this.idle) return this.writeThrough('', frame);

    this.pending.push(frame);
    this.pendingChars += frame.length;
    const backlogged = this.buffered > this.highWaterMark;

    if (backlogged) this.wasBacklogged = true;

    let hold = false;

    if (more) {
      const now = performance.now();

      if (this.turn !== undefined) hold = now - this.heldSince < MAX_HOLD_MS;
      else if (now - this.lastMore < MAX_HOLD_MS) {
        hold = true;
        this.heldSince = now;
      }

      this.lastMore = now;
    }

    if (this.scheduled) return true;

    if (hold && !backlogged) {
      this.turn ??= setImmediate(this.flushTurn);

      return true;
    }

    this.scheduled = true;
    queueMicrotask(() => this.flush());

    return true;
  }

  /**
   * Queue the frame `<length>#<json>`, as write() does. One written through is handed to the
   * socket as its header, then its JSON, so the JSON isn't copied into one string.
   */
  writeFrame(json: string, more = false): boolean {
    const header = `${json.length}#`;

    if (more || json.length < WRITE_THROUGH || !this.idle) return this.write(header + json, more);

    if (this.closed || this.overflows(header.length + json.length)) return false;

    return this.writeThrough(header, json);
  }

  /** Resolves once the writer isn't backlogged (or is closed). */
  writable(): Promise<void> {
    if (!this.backlogged) return Promise.resolve();

    this.wasBacklogged = true;

    return new Promise((resolve) => this.writableWaiters.push(resolve));
  }

  /** Resolves once the socket took every frame; rejects (WriterClosedError) if one is lost. */
  flushed(): Promise<void> {
    if (this.closed)
      return this.lostUnsent ? Promise.reject(new WriterClosedError()) : Promise.resolve();

    if (this.sent) return Promise.resolve();

    return new Promise((resolve, reject) => this.flushWaiters.push({ resolve, reject }));
  }

  /** The socket can take more (Bun's `drain` handler). */
  drain(): void {
    if (this.closed) return;

    this.queue.send();

    if (this.queuedBytes === 0 && this.pending.length > 0 && !this.scheduled) this.flush();

    this.settle();
  }

  /** The socket closed: drop what's queued; flushed() waiters fail if any was, or `lost`. */
  close(lost = false): void {
    if (this.closed) return;

    const unsent = (this.lostUnsent = lost || this.queuedBytes > 0 || this.pending.length > 0);

    this.closed = true;
    clearImmediate(this.turn);
    this.turn = undefined;
    this.pending = [];
    this.pendingChars = 0;
    this.queue.clear();

    for (const w of this.flushWaiters.splice(0))
      if (unsent) w.reject(new WriterClosedError());
      else w.resolve();

    for (const wake of this.writableWaiters.splice(0)) wake();
  }

  /** The socket took every byte written so far (a flush may still be due, with nothing). */
  private get sent(): boolean {
    return this.pending.length === 0 && this.queuedBytes === 0;
  }

  /** Nothing waits to be flushed or sent. */
  private get idle(): boolean {
    return !this.scheduled && this.turn === undefined && this.queuedBytes === 0;
  }

  private readonly flushTurn = (): void => {
    this.turn = undefined;

    if (!this.scheduled) this.flush();
  };

  private flush(): void {
    this.scheduled = false;
    clearImmediate(this.turn);
    this.turn = undefined;

    if (this.closed) return;

    this.writePending();
    this.settle();
  }

  /** Past maxSendBuffer with `chars` more: the writer is closed and onOverflow told. */
  private overflows(chars: number): boolean {
    const bytes = this.buffered + chars;

    if (this.maxSendBuffer <= 0 || bytes <= this.maxSendBuffer) return false;

    this.close(true);
    this.options.onOverflow?.(bytes);

    return true;
  }

  /**
   * The first large frame of a tick (`head`, then `text`) goes out now, the writer being
   * idle. On the microtask it would wait for the caller's other work (the rest of the read:
   * requests parsed and handled) while the peer idles. Frames after it in the tick wait for
   * the flush this schedules, which also wakes waiters.
   */
  private writeThrough(head: string, text: string | Uint8Array): boolean {
    if (head) this.send(head);

    if (!this.closed) this.put(text);

    if (this.closed) return false;

    if (this.backlogged) this.wasBacklogged = true;

    this.scheduled = true;
    queueMicrotask(() => this.flush());

    return true;
  }

  /** put() the frames waiting, joined (as text, or as bytes when any is bytes). */
  private writePending(): void {
    if (this.pending.length === 0) return;

    const frames = this.pending;

    this.pending = [];
    this.pendingChars = 0;

    if (frames.length === 1) return this.put(frames[0]!);

    if (frames.every((f) => typeof f === 'string')) return this.put(frames.join(''));

    this.put(Buffer.concat(frames.map((f) => (typeof f === 'string' ? encoder.encode(f) : f))));
  }

  /** Hand `frame` to the socket, or queue it behind the bytes the socket hasn't taken yet. */
  private put(frame: string | Uint8Array): void {
    if (this.queuedBytes > 0)
      this.queue.push(typeof frame === 'string' ? encoder.encode(frame) : frame);
    else this.send(frame);
  }

  /** Hand `frame` to the socket (text as UTF-8); queue the bytes it didn't take. */
  private send(frame: string | Uint8Array): void {
    if (typeof frame !== 'string') return this.sendBytes(frame);

    const text = frame;
    const wrote = this.socket.write(text);

    if (wrote < 0) return this.close(true);

    if (wrote > 0) this.lastSent = Date.now();

    // write() counts bytes and text.length UTF-16 units, each at least one byte: fewer bytes
    // than units is a partial write, at least as many needs the byte length to tell.
    if (wrote >= text.length && wrote === Buffer.byteLength(text, 'utf8')) return;

    for (const chunk of utf8Remainder(text, wrote)) if (chunk.length > 0) this.queue.push(chunk);
  }

  private sendBytes(bytes: Uint8Array): void {
    const wrote = this.socket.write(bytes);

    if (wrote < 0) return this.close(true);

    if (wrote > 0) this.lastSent = Date.now();

    if (wrote < bytes.length) this.queue.push(bytes.subarray(wrote));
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

    if (this.sent) for (const w of this.flushWaiters.splice(0)) w.resolve();
  }
}
