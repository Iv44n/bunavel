import type { SQL } from 'bun';
import type { SqlDialectName } from '../store-kit.types';

/**
 * Run a store's own statements apart from the app's transactions. Bun's SQLite client is one
 * connection: a statement sent while a `sql.begin()` is open on it runs inside that transaction
 * (and rolls back with it). So on SQLite `fn` runs in a `BEGIN IMMEDIATE` of its own, which
 * waits for the app's to end instead of joining it; IMMEDIATE takes the write lock up front, so
 * two processes on one file wait for each other (busy timeout) instead of failing a
 * read-to-write upgrade. Elsewhere `fn` gets the pool.
 */
export function outsideAppTransactions<T>(
  sql: SQL,
  dialect: SqlDialectName,
  fn: (sql: SQL) => Promise<T>,
): Promise<T> {
  if (dialect !== 'sqlite') return fn(sql);

  return sql.begin('immediate', (tx) => fn(tx)) as Promise<T>;
}
