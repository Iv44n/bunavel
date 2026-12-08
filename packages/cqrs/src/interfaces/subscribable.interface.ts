/**
 * Anything with `subscribe(observer)` returning something with `unsubscribe()`, which
 * includes an RxJS Observable. A saga may return one instead of an async iterable.
 */
export interface Subscribable<T> {
  subscribe(observer: {
    next: (value: T) => void;
    error: (error: unknown) => void;
    complete: () => void;
  }): { unsubscribe(): void };
}
