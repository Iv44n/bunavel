import type { SQL } from 'bun';
import type { WorkflowDialectName } from '../../workflows.types';

/**
 * @internal What differs between Postgres, MySQL and SQLite. Everything else is shared SQL in
 * the store, written with Bun's tagged templates (which bind parameters in each adapter's
 * style); `placeholder()` serves the raw statements run through other drivers' transactions.
 */
export interface WorkflowDialect {
  readonly name: WorkflowDialectName;
  /** LISTEN/NOTIFY (Postgres). */
  readonly supportsListen: boolean;
  /** `for update skip locked`, or nothing where a claim already holds the only write lock. */
  readonly skipLocked: string;
  /** `for update`, or nothing on SQLite (its write lock covers it). */
  readonly forUpdate: string;
  /**
   * `for share`, or nothing on SQLite: a lease check in a single statement takes it, so the
   * statement waits for a claim changing that row and then reads its commit.
   */
  readonly forShare: string;
  /** The `n`th (1-based) bind placeholder in raw SQL. */
  placeholder(n: number): string;
  /** One-time connection setup (SQLite's busy timeout). */
  prepare?(sql: SQL): Promise<void>;
  /**
   * A transaction for the store's own work: READ COMMITTED on Postgres and MySQL (claims and
   * lock rows rely on each statement seeing the latest commits), `BEGIN IMMEDIATE` on SQLite.
   */
  transaction<T>(sql: SQL, fn: (tx: SQL) => Promise<T>): Promise<T>;
  /** `insert ... ` that skips a row whose primary key exists: the statement's head and tail. */
  insertIgnore(columns: string): { head: string; tail: string };
  /** The upsert tail that updates `columns` from the new row unless `guard` (SQL) holds for the old. */
  upsertTail(conflict: string, columns: string[], table: string, guard?: string): string;
  /** Lock (creating if needed) a row of the locks table until the transaction ends. */
  lockRow(tx: SQL, table: string, key: string): Promise<void>;
  /** Run the migrations under a database-wide lock. */
  withMigrationLock<T>(sql: SQL, fn: (tx: SQL) => Promise<T>): Promise<T>;
  /** Errors safe to retry a store transaction on (deadlock, lock wait, busy). */
  isTransient(error: unknown): boolean;
}

export function errnoOf(error: unknown): number {
  const e = error as { errno?: unknown } | null;

  return typeof e?.errno === 'number' ? e.errno : -1;
}

export function codeOf(error: unknown): string {
  const e = error as { code?: unknown } | null;

  return typeof e?.code === 'string' ? e.code : '';
}
