import { SQL } from 'bun';

/**
 * The Bun.sql handle a value stands for: the value itself when it is one (a pool, a reserved
 * connection, a `sql.begin()` or savepoint handle), or the one under an ORM wrapper. A
 * Drizzle database or transaction on its `bun-sql` drivers keeps it as `session.client` (the
 * `sql.begin()` handle inside a transaction), or `$client` on a database. `undefined` when
 * there is none.
 *
 * `session.client` is not part of Drizzle's typed API (checked on drizzle-orm 0.45 and 1.0),
 * so callers that need a handle throw a clear error when this returns `undefined`.
 */
export function unwrapSql(value: unknown): SQL | undefined {
  if (value instanceof SQL) return value;
  if (value === null || (typeof value !== 'object' && typeof value !== 'function'))
    return undefined;
  const session = (value as { session?: { client?: unknown } }).session;
  const client = session?.client ?? (value as { $client?: unknown }).$client;
  return client instanceof SQL ? client : undefined;
}
