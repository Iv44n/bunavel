import type { SQL } from 'bun';
import { unwrapSql } from '@bunavel/sql';
import { isBunTransaction } from '@bunavel/store-kit';
import { OutboxTransactionRequiredError } from '../errors';

/**
 * The `sql.begin()` handle to write in: `tx` itself, or the one under a Drizzle transaction
 * (its `bun-sql` session keeps it as `session.client`, the same path as `bunSqlOf()`).
 * Anything else is refused, naming what was passed.
 */
export function transactionHandle(tx: unknown, where: string): SQL {
  const sql = unwrapSql(tx);

  if (sql && isBunTransaction(sql)) return sql;

  if (sql) throw new OutboxTransactionRequiredError(where, sql === tx ? 'connection' : 'database');

  throw new OutboxTransactionRequiredError(where, 'unknown');
}
