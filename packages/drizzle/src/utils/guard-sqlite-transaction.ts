import type { DrizzleDatabase } from '../drizzle.types';

type Transaction = (fn: (tx: unknown) => unknown, config?: unknown) => unknown;

const ADVICE =
  'Use DrizzleTransactionHost.withTransaction() or @Transactional(), or a synchronous callback' +
  ' that runs its queries (.run(), .all(), .get()) before returning.';

/**
 * Guards `db.transaction()` on a bun:sqlite database. Drizzle's `bun-sqlite` driver wraps the
 * callback in bun:sqlite's synchronous transaction, which commits when the callback returns:
 * for an async callback that is its first `await`, and a throw after it rolls nothing back.
 *
 * - An `async` callback is refused before it runs.
 * - A callback that returns a promise or another thenable (`tx => tx.insert(...)`, an
 *   unexecuted query) makes it throw inside the transaction, so what ran before its first
 *   `await` rolls back. Whatever the callback left running continues on its own, on
 *   autocommit: that part can't be undone.
 *
 * Synchronous callbacks are untouched. Only this database object changes (an own
 * `transaction` property), not Drizzle's classes.
 */
export function guardSqliteTransaction(db: DrizzleDatabase, name: string): void {
  const original = db.transaction as unknown as Transaction;
  const refuse = (what: string) =>
    new TypeError(
      `Drizzle database "${name}" is on bun:sqlite, whose transactions are synchronous: ${what}. ${ADVICE}`,
    );

  Object.defineProperty(db, 'transaction', {
    configurable: true,
    writable: true,
    value: function transaction(this: unknown, fn: (tx: unknown) => unknown, config?: unknown) {
      if (typeof fn !== 'function') return original.call(this, fn, config);

      if ((fn as { [Symbol.toStringTag]?: string })[Symbol.toStringTag] === 'AsyncFunction')
        throw refuse('an async callback would commit at its first await');

      return original.call(
        this,
        (tx: unknown) => {
          const result = fn(tx);

          if (isThenable(result)) {
            if (result instanceof Promise) result.catch(() => {});

            throw refuse(
              'the callback returned a promise or an unexecuted query, so the transaction was' +
                ' rolled back (anything it left running continues outside it)',
            );
          }

          return result;
        },
        config,
      );
    },
  });
}

function isThenable(value: unknown): boolean {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}
