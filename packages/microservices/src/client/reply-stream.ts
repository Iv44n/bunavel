/** Where a request's replies go, as they arrive. */
export interface ReplySink<T> {
  next(value: T): void;
  error(error: unknown): void;
  complete(): void;
  /** Values received and not read yet (an iterated reply; 0 when awaited). */
  buffered?(): number;
  /** Calls `fn` each time the reader takes a value, to resume a paused source. */
  onRead?(fn: () => void): void;
}

/** A started request, as the stream drives it. */
export interface RequestHandle {
  /** Give the request up (the consumer stopped early). */
  abandon(): void;
  /** The consumer took a value of a streamed reply (it may now take more). */
  pulled?(): void;
  /** The consumer waits for the next value: none is queued. */
  waiting?(): void;
}

/**
 * Starts the request (`iterating`: its values are read one by one, at the consumer's pace);
 * returns what abandons it, or a RequestHandle.
 */
export type StartRequest<T> = (
  sink: ReplySink<T>,
  iterating: boolean,
) => (() => void) | RequestHandle;

const handleOf = (started: (() => void) | RequestHandle): RequestHandle =>
  typeof started === 'function' ? { abandon: started } : started;

/**
 * What `ClientProxy.send()` returns, in place of an Observable: await it for the reply
 * (the last value, once the server says it's done), or iterate it for each value of a
 * streamed reply. Like an Observable it is cold: nothing is sent until it is awaited or
 * iterated, and awaiting it again doesn't send again. It can be awaited or iterated, not
 * both, and iterated once.
 *
 *   const sum = await client.send<number>('sum', [1, 2]);
 *   for await (const progress of client.send('import', file)) {}
 */
export class ReplyStream<T> implements PromiseLike<T>, AsyncIterable<T> {
  private mode: 'none' | 'promise' | 'iterator' = 'none';
  private result: Promise<T> | undefined;

  private start: StartRequest<T> | undefined;

  constructor(start: StartRequest<T>) {
    this.start = start;
  }

  /** Starts the request, once: the start function (and the data it holds) is let go. */
  private begin(sink: ReplySink<T>, iterating: boolean): (() => void) | RequestHandle {
    const start = this.start!;

    this.start = undefined;

    return start(sink, iterating);
  }

  // oxlint-disable-next-line unicorn/no-thenable -- awaiting a reply is the point
  then<A = T, B = never>(
    onfulfilled?: ((value: T) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return this.promise().then(onfulfilled, onrejected);
  }

  catch<B = never>(onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null): Promise<T | B> {
    return this.promise().catch(onrejected);
  }

  finally(onfinally?: (() => void) | null): Promise<T> {
    return this.promise().finally(onfinally);
  }

  /** The reply as a Promise (sends the request, once). */
  toPromise(): Promise<T> {
    return this.promise();
  }

  private promise(): Promise<T> {
    if (this.result) return this.result;

    if (this.mode === 'iterator')
      throw new TypeError('This reply is being iterated: it cannot be awaited too');

    this.mode = 'promise';

    return (this.result = new Promise<T>((resolve, reject) => {
      let last: T | undefined;

      this.begin(
        {
          next: (value) => {
            last = value;
          },
          error: reject,
          complete: () => resolve(last as T),
        },
        false,
      );
    }));
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    if (this.mode !== 'none')
      throw new TypeError(
        this.mode === 'promise'
          ? 'This reply is being awaited: it cannot be iterated too'
          : 'A reply can be iterated once',
      );

    this.mode = 'iterator';
    const queue: T[] = [];
    let done = false;
    let failure: { error: unknown } | undefined;
    // Every pending next() waits here: they may be called without awaiting the previous one.
    let wakers: Array<() => void> = [];
    let handle: RequestHandle | undefined;
    let onRead: (() => void) | undefined;

    const notify = () => {
      const ws = wakers;

      wakers = [];

      for (const w of ws) w();
    };

    const sink: ReplySink<T> = {
      next: (value) => {
        queue.push(value);
        notify();
      },
      error: (error) => {
        failure = { error };
        done = true;
        notify();
      },
      complete: () => {
        done = true;
        notify();
      },
      buffered: () => queue.length,
      onRead: (fn) => {
        onRead = fn;
      },
    };

    return {
      next: async (): Promise<IteratorResult<T>> => {
        handle ??= handleOf(this.begin(sink, true));

        for (;;) {
          if (queue.length > 0) {
            const value = queue.shift()!;

            onRead?.();
            handle.pulled?.();

            return { done: false, value };
          }

          if (failure) {
            const { error } = failure;

            failure = undefined;
            throw error;
          }

          if (done) return { done: true, value: undefined };

          handle.waiting?.();
          await new Promise<void>((resolve) => wakers.push(resolve));
        }
      },
      return: async (): Promise<IteratorResult<T>> => {
        // Breaking out of `for await` abandons the request.
        if (!done) handle?.abandon();

        done = true;
        queue.length = 0;
        notify();

        return { done: true, value: undefined };
      },
    };
  }
}
