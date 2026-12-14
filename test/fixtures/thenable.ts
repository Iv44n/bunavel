/**
 * A lazy, non-native thenable, like a query builder (PrismaPromise, a Drizzle query, a
 * Mongoose Query): its work starts when something calls then(), and it carries plain fields
 * of its own, so serializing it instead of awaiting it gives a wrong but plausible body.
 */
export class Lazy<T> implements PromiseLike<T> {
  readonly kind = 'query';
  calls = 0;

  constructor(private readonly work: () => T | PromiseLike<T>) {}

  // oxlint-disable-next-line unicorn/no-thenable -- deliberately a non-native thenable
  then<A = T, B = never>(
    ok?: ((value: T) => A | PromiseLike<A>) | null,
    fail?: ((error: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    this.calls++;

    return Promise.resolve().then(this.work).then(ok, fail);
  }
}

/** A Lazy that runs `work` once awaited: its value, or its throw as the rejection. */
export const lazy = <T>(work: () => T | PromiseLike<T>): Lazy<T> => new Lazy(work);
