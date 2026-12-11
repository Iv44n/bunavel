const DONE: IteratorReturnResult<undefined> = Object.freeze({ value: undefined, done: true });

export interface ChannelHooks {
  /** The queue reached `warnAt` values while a reader was attached (once per crossing). */
  highWater(size: number): void;
  /** A value was dropped: no reader for `warnAt` values (called once per channel). */
  dropped(held: number): void;
}

/**
 * A saga's queue: one reader at a time, open until closed. Published events wait here
 * until the saga pulls them, so a slow saga never makes `publish()` wait.
 *
 * - While a reader is attached the queue is unbounded (with a warning at `warnAt`).
 * - While none is (a saga still setting up, between a failed run and its restart, or
 *   between two loops), up to `warnAt` values are held for the next reader; beyond that
 *   they are dropped, with one warning.
 * - Closing drops everything; later pushes are ignored.
 *
 * `backlog` counts held values plus one taken and not yet finished (the reader hasn't
 * asked for the next one). `whenIdle()` resolves only when that reaches 0 or the channel
 * closes, so waiting on it never spins.
 */
export class Channel<T> {
  private buffer: T[] = [];
  private head = 0;
  /** Pending next() calls, oldest first (a reader may call next() without awaiting). */
  private waiters: Array<(result: IteratorResult<T>) => void> = [];
  /** The current reader; a new one (after a restart) detaches the previous. */
  private reader: object | undefined;
  private closed = false;
  /** A value was handed out and the reader hasn't asked for the next one yet. */
  private outstanding = false;
  private idleWaiters: Array<() => void> = [];
  private warned = false;
  private droppedOnce = false;
  /** Some reader attached at some point. */
  everRead = false;
  /** The last reader left on its own (return()): what it left behind isn't awaited. */
  private left = false;
  /** Values handed to readers so far. */
  delivered = 0;

  constructor(
    private readonly warnAt: number,
    private readonly hooks: ChannelHooks,
  ) {}

  /** Values waiting, plus one being processed. */
  get backlog(): number {
    return this.buffer.length - this.head + (this.outstanding ? 1 : 0);
  }

  /** A reader is attached. */
  get reading(): boolean {
    return this.reader !== undefined;
  }

  /**
   * What `whenIdle()` waits for: the backlog, unless the last reader left on its own (the
   * saga stopped reading by choice, so nothing says it will read again).
   */
  get pending(): number {
    return this.left ? 0 : this.backlog;
  }

  push(value: T): void {
    if (this.closed) return;

    const waiter = this.waiters.shift();

    if (waiter) {
      this.delivered++;
      this.outstanding = true;
      waiter({ value, done: false });

      return;
    }

    const size = this.buffer.length - this.head;

    if (!this.reader && size >= this.warnAt) {
      if (!this.droppedOnce) {
        this.droppedOnce = true;
        this.hooks.dropped(size);
      }

      return;
    }

    this.buffer.push(value);

    if (size + 1 >= this.warnAt && !this.warned && this.reader) {
      this.warned = true;
      this.hooks.highWater(size + 1);
    }
  }

  /** Ends every reader and drops the queue; later pushes are ignored. */
  close(): void {
    this.closed = true;
    this.buffer = [];
    this.head = 0;
    this.detach();
  }

  /** A restarted run will read again: what is held counts as pending again. */
  rearm(): void {
    this.left = false;
  }

  /** Ends the current reader (its pending next() calls resolve done); the queue is kept. */
  detach(): void {
    this.reader = undefined;
    this.outstanding = false;
    const waiters = this.waiters;

    this.waiters = [];

    for (const waiter of waiters) waiter(DONE);

    this.settleIdle();
  }

  /** Resolves when nothing is pending (see `pending`), or the channel closes. */
  whenIdle(): Promise<void> {
    if (this.pending === 0) return Promise.resolve();

    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  /** A reader for the held and future values. Only one may read at a time. */
  read(): AsyncIterator<T> {
    if (this.reader) {
      throw new TypeError(
        "A saga's event stream can be iterated only once at a time: use one loop " +
          '(ofType() takes several classes) instead of iterating it twice',
      );
    }

    const token = {};

    this.reader = token;
    this.everRead = true;
    this.left = false;

    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.reader !== token || this.closed) return Promise.resolve(DONE);

        this.outstanding = false;

        if (this.head < this.buffer.length) {
          const value = this.take();

          this.delivered++;
          this.outstanding = true;

          return Promise.resolve({ value, done: false });
        }

        this.settleIdle();

        return new Promise((resolve) => this.waiters.push(resolve));
      },
      return: (): Promise<IteratorResult<T>> => {
        if (this.reader === token) {
          this.left = true;
          this.detach();
          // A crash also ends the reader this way; the restart calls rearm() first.
          setImmediate(() => {
            if (this.left && !this.reader && !this.closed) this.capHeld();
          });
        }

        return Promise.resolve(DONE);
      },
    };
  }

  private take(): T {
    const value = this.buffer[this.head++]!;

    if (this.head === this.buffer.length) {
      this.buffer = [];
      this.head = 0;
    } else if (this.head >= 1024 && this.head * 2 >= this.buffer.length) {
      this.buffer = this.buffer.slice(this.head);
      this.head = 0;
    }

    if (this.warned && this.buffer.length - this.head < this.warnAt) this.warned = false;

    return value;
  }

  /**
   * A reader that left may have left a long queue behind (it was unbounded while it read):
   * keep the oldest `warnAt`, as for any saga that isn't reading, and drop the rest.
   */
  private capHeld(): void {
    const size = this.buffer.length - this.head;

    if (size <= this.warnAt) return;

    this.buffer = this.buffer.slice(this.head, this.head + this.warnAt);
    this.head = 0;

    if (!this.droppedOnce) {
      this.droppedOnce = true;
      this.hooks.dropped(this.warnAt);
    }
  }

  private settleIdle(): void {
    if (this.idleWaiters.length === 0 || this.pending > 0) return;

    const waiters = this.idleWaiters;

    this.idleWaiters = [];

    for (const resolve of waiters) resolve();
  }
}
