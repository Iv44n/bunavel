import type { SQL, TransactionSQL } from 'bun';

const ROLLBACK = Symbol('rollback');

/**
 * A Bun.sql client that keeps each test's writes in one transaction. Between `begin()` and
 * `rollback()` every query runs in that transaction, and `begin()` on the client (what Drizzle
 * calls for a transaction) opens a savepoint in it instead, so the app's transactions still
 * commit or roll back on their own. `rollback()` then undoes the whole test. Outside a test
 * (while the app boots), queries go to the pool and stay.
 */
export class TestTransaction {
  /** Give this to `drizzle({ client })`. */
  readonly client: SQL;
  private tx: TransactionSQL | undefined;
  private release: (() => void) | undefined;
  private ended: Promise<void> | undefined;

  constructor(private readonly pool: SQL) {
    this.client = new Proxy(pool, {
      get: (target, key) => {
        const live = this.tx ?? target;

        if (key === 'begin' && this.tx) return this.tx.savepoint.bind(this.tx);

        // Like the pool it stands for, the client is no transaction itself: code that needs
        // one (the outbox) still refuses it outside the app's transactions.
        if (key === 'savepoint') return undefined;

        const value: unknown = Reflect.get(live, key, live);

        return typeof value === 'function' ? value.bind(live) : value;
      },
      apply: (target, _, args) => Reflect.apply(this.tx ?? target, undefined, args),
    });
  }

  /** Opens the test's transaction (after the last one has ended). */
  async begin(): Promise<void> {
    await this.ended;

    const opened = Promise.withResolvers<void>();
    const done = Promise.withResolvers<void>();

    this.release = done.resolve;
    this.ended = this.pool
      .begin(async (tx) => {
        // A test that hangs on a lock fails after seconds instead of blocking the next ones,
        // and its rollback can't wait behind it for long.
        await tx`set local lock_timeout = '5s'`;
        await tx`set local statement_timeout = '20s'`;
        this.tx = tx;
        opened.resolve();
        await done.promise;
        throw ROLLBACK; // a callback that throws rolls the transaction back
      })
      .catch((error: unknown) => {
        if (error !== ROLLBACK) console.error('The test transaction failed:', error);
      })
      .finally(() => {
        this.tx = undefined;
      });
    // A failed begin settles `ended` before the callback runs.
    await Promise.race([opened.promise, this.ended]);

    if (!this.tx) throw new Error('Could not open the test transaction');
  }

  /**
   * Rolls back everything the test wrote and frees the connection. Runs in `afterEach`, so
   * also after a test that threw or timed out.
   */
  async rollback(): Promise<void> {
    this.release?.();
    this.release = undefined;
    await this.ended;
  }
}
