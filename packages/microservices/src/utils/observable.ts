import { OBSERVABLE_HIGH_WATER } from '../microservices.constants';

/** What a handler may return to stream its replies push-style: an RxJS Observable, or any such. */
export interface Subscribable<T = unknown> {
  subscribe(observer: {
    next(value: T): void;
    error(error: unknown): void;
    complete(): void;
  }): { unsubscribe(): void } | (() => void) | void;
}

/** Has a `subscribe` method (and isn't an async iterable, which is streamed as one). */
export function isSubscribable(value: unknown): value is Subscribable {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Partial<Subscribable>).subscribe === 'function' &&
    typeof (value as Partial<AsyncIterable<unknown>>)[Symbol.asyncIterator] !== 'function'
  );
}

/**
 * A Subscribable as an async iterable: each emission is an item, an error throws, complete
 * ends it. Subscribed on the first next(); return() (a stream stopped early, even while
 * waiting for an emission) unsubscribes. An Observable can't be paused, so what it emits
 * ahead of the reader is queued: past OBSERVABLE_HIGH_WATER items, `warn` is told once.
 */
export function fromSubscribable<T>(
  source: Subscribable<T>,
  warn?: (message: string) => void,
): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<T> {
      const queue: T[] = [];
      let ended = false;
      let failure: { error: unknown } | undefined;
      let wake: (() => void) | undefined;
      let teardown: (() => void) | undefined;
      let started = false;
      let stopped = false;
      let warned = false;

      const notify = () => {
        const w = wake;

        wake = undefined;
        w?.();
      };

      const unsubscribe = () => {
        stopped = true;
        const t = teardown;

        teardown = undefined;
        t?.();
      };

      const start = () => {
        started = true;
        const sub = source.subscribe({
          next: (value) => {
            if (ended || stopped) return;

            queue.push(value);

            if (!warned && queue.length > OBSERVABLE_HIGH_WATER) {
              warned = true;
              warn?.(
                `An Observable ran more than ${OBSERVABLE_HIGH_WATER} emissions ahead of its reader: they are queued (an Observable can't be paused)`,
              );
            }

            notify();
          },
          error: (error) => {
            if (ended || stopped) return;

            failure = { error };
            ended = true;
            notify();
          },
          complete: () => {
            if (ended || stopped) return;

            ended = true;
            notify();
          },
        });

        teardown =
          typeof sub === 'function'
            ? sub
            : sub && typeof sub.unsubscribe === 'function'
              ? () => sub.unsubscribe()
              : undefined;
      };

      return {
        next: async () => {
          if (!started) start();

          for (;;) {
            if (queue.length > 0) return { done: false, value: queue.shift()! };

            if (failure) {
              const { error } = failure;

              failure = undefined;
              throw error;
            }

            if (ended || stopped) return { done: true, value: undefined };

            await new Promise<void>((resolve) => (wake = resolve));
          }
        },
        return: async () => {
          if (!ended) unsubscribe();

          ended = true;
          queue.length = 0;
          notify();

          return { done: true, value: undefined };
        },
      };
    },
  };
}
