import type { MessageClass } from './cqrs.types';
import type { IEvent } from './interfaces/message.interface';

type Awaitable<T> = T | PromiseLike<T>;

/**
 * The events a saga sees: an async iterable with a few chainable operators. Use it in a
 * `for await` loop (or an async generator), or chain operators and return the result:
 *
 *   @Saga()
 *   shipping = (events: EventStream) =>
 *     events.ofType(OrderPaid).map((e) => new ShipOrder(e.orderId));
 *
 * Operators are lazy and pull one event at a time, in order. A callback may be async:
 * the next event waits for it.
 */
export class EventStream<T = IEvent> implements AsyncIterable<T> {
  constructor(private readonly source: () => AsyncIterator<T>) {}

  /** Wraps any async iterable (or iterable) in a stream. */
  static from<T>(iterable: AsyncIterable<T> | Iterable<T>): EventStream<T> {
    return new EventStream(() =>
      Symbol.asyncIterator in iterable
        ? iterable[Symbol.asyncIterator]()
        : spread(iterable)[Symbol.asyncIterator](),
    );
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return this.source();
  }

  /** Only events that are instances of one of these classes (subclasses included). */
  ofType<const C extends readonly MessageClass[]>(
    ...types: C
  ): EventStream<InstanceType<C[number]>> {
    if (types.length === 0) throw new TypeError('ofType() needs at least one class');

    for (const type of types) {
      if (typeof type !== 'function') throw new TypeError('ofType() takes classes');
    }

    return this.filter((event): event is T & InstanceType<C[number]> =>
      types.some((type) => event instanceof type),
    );
  }

  /** Only the events for which `predicate` is truthy. */
  filter<S extends T>(predicate: (value: T) => value is S): EventStream<S>;
  filter(predicate: (value: T) => Awaitable<unknown>): EventStream<T>;
  filter(predicate: (value: T) => Awaitable<unknown>): EventStream<T> {
    return new EventStream(() => filtered(this, predicate));
  }

  /** Each value, transformed. */
  map<U>(fn: (value: T) => Awaitable<U>): EventStream<U> {
    return new EventStream(() => mapped(this, fn));
  }

  /** Each value turned into any number of values (an array, a generator...), flattened. */
  flatMap<U>(fn: (value: T) => Awaitable<Iterable<U> | AsyncIterable<U>>): EventStream<U> {
    return new EventStream(() => flattened(this, fn));
  }

  /** Calls `fn` for each value (logging, metrics) and passes the value on unchanged. */
  tap(fn: (value: T) => Awaitable<unknown>): EventStream<T> {
    return new EventStream(() => tapped(this, fn));
  }
}

async function* spread<T>(iterable: Iterable<T>): AsyncGenerator<T> {
  yield* iterable;
}

async function* filtered<T>(
  source: AsyncIterable<T>,
  predicate: (value: T) => Awaitable<unknown>,
): AsyncGenerator<T> {
  for await (const value of source) if (await predicate(value)) yield value;
}

async function* mapped<T, U>(
  source: AsyncIterable<T>,
  fn: (value: T) => Awaitable<U>,
): AsyncGenerator<U> {
  for await (const value of source) yield await fn(value);
}

async function* flattened<T, U>(
  source: AsyncIterable<T>,
  fn: (value: T) => Awaitable<Iterable<U> | AsyncIterable<U>>,
): AsyncGenerator<U> {
  for await (const value of source) yield* await fn(value);
}

async function* tapped<T>(
  source: AsyncIterable<T>,
  fn: (value: T) => Awaitable<unknown>,
): AsyncGenerator<T> {
  for await (const value of source) {
    await fn(value);
    yield value;
  }
}
