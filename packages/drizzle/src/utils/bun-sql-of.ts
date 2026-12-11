import type { SQL } from 'bun';
import { unwrapSql } from '@bunavel/sql';

/**
 * The Bun.sql handle under a Drizzle database or transaction on a `bun-sql` driver. For a
 * transaction (or a savepoint in one) it is the handle of Bun's `sql.begin()`, so anything
 * that takes a Bun.sql transaction writes in Drizzle's:
 *
 *   await db.transaction(async (tx) => {
 *     await tx.insert(orders).values(order);
 *     const sql = bunSqlOf(tx);
 *     await sql`select pg_advisory_xact_lock(${order.customerId})`; // in the same transaction
 *   });
 *
 * (`Outbox.add()` takes the Drizzle `tx` directly, through the same path.) Drizzle's
 * `bun-sql` session keeps that handle as its `client`, a field outside Drizzle's typed API
 * (checked against drizzle-orm 0.45 and 1.0). bun:sqlite has no Bun.sql handle, so it throws.
 */
export function bunSqlOf(dbOrTx: unknown): SQL {
  const sql = unwrapSql(dbOrTx);

  if (sql) return sql;

  throw new TypeError(
    "bunSqlOf(): not a Drizzle database or transaction on Bun.sql (drizzle-orm/bun-sql's drivers)",
  );
}
