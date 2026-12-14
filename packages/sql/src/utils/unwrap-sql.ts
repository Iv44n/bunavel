import { SQL } from 'bun';
import { currentOf } from '@bunavel/core/internal';

// ORM transaction objects that keep their Bun.sql handle out of reach (a Prisma transaction
// client on PrismaBunSql), bound to it by the package that opened the transaction.
const bound = new WeakMap<object, SQL>();

/**
 * Binds an ORM object to the Bun.sql handle under it, so `unwrapSql()` (and through it
 * `Outbox.add()`) finds it. `@bunavel/prisma` binds each transaction client it opens on
 * `PrismaBunSql` to that transaction's `sql.begin()` handle.
 */
export function bindSqlHandle(wrapper: object, sql: SQL): void {
  bound.set(wrapper, sql);
}

/**
 * The Bun.sql handle a value stands for: the value itself when it is one (a pool, a reserved
 * connection, a `sql.begin()` or savepoint handle), or the one under an ORM wrapper. A
 * Drizzle database or transaction on its `bun-sql` drivers keeps it as `session.client` (the
 * `sql.begin()` handle inside a transaction), or `$client` on a database; other wrappers are
 * bound with `bindSqlHandle()`. An injected `@InjectPrisma()` or `@InjectDrizzle()` client
 * stands for the transaction in progress. `undefined` when there is none.
 *
 * `session.client` is not part of Drizzle's typed API (checked on drizzle-orm 0.45 and 1.0),
 * so callers that need a handle throw a clear error when this returns `undefined`.
 */
export function unwrapSql(given: unknown): SQL | undefined {
  // An injected client that follows transactions: the transaction in progress, if any.
  const value = currentOf(given);

  if (value instanceof SQL) return value;

  if (value === null || (typeof value !== 'object' && typeof value !== 'function'))
    return undefined;

  const handle = bound.get(value);

  if (handle) return handle;

  const session = (value as { session?: { client?: unknown } }).session;
  const client = session?.client ?? (value as { $client?: unknown }).$client;

  return client instanceof SQL ? client : undefined;
}
