import type { SQL } from 'bun';
import type { MigrationLockNames } from '../interfaces/migration-lock-names.interface';
import type { SqlDialectName } from '../store-kit.types';

/**
 * Run `fn` under a database-wide lock, so instances booting together migrate once: an advisory
 * lock held for a transaction on Postgres, `GET_LOCK()` (60 s) on a reserved connection on
 * MySQL (whose DDL commits at once anyway), and `BEGIN IMMEDIATE` (the one write lock) on
 * SQLite. `fn` gets the connection holding the lock.
 */
export async function withMigrationLock<T>(
  sql: SQL,
  dialect: SqlDialectName,
  names: MigrationLockNames,
  fn: (tx: SQL) => Promise<T>,
): Promise<T> {
  if (dialect === 'sqlite') return sql.begin('immediate', (tx) => fn(tx)) as Promise<T>;

  if (dialect === 'postgres')
    return sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${names.postgres}))`;

      return fn(tx);
    }) as Promise<T>;

  const c = await sql.reserve();

  try {
    const [row] = await c<Array<{ ok: number | null }>>`select get_lock(${names.mysql}, 60) as ok`;

    if (Number(row?.ok) !== 1) throw new Error('timed out waiting for the migration lock');

    try {
      return await fn(c);
    } finally {
      await c`select release_lock(${names.mysql})`.catch(() => {});
    }
  } finally {
    c.release();
  }
}
