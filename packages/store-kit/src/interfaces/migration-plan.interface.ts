import type { SqlDialectName } from '../store-kit.types';
import type { MigrationLockNames } from './migration-lock-names.interface';
import type { MigrationStep } from './migration-step.interface';

/** What a store's schema is made of, and how its migrations run. */
export interface MigrationPlan {
  readonly dialect: SqlDialectName;
  /**
   * The table recording applied versions (`version`, `applied_at`), as Bun's `sql(name)` takes
   * it: `name` or `schema.name`.
   */
  readonly table: string;
  /** Every version, oldest first. */
  readonly steps: readonly MigrationStep[];
  /**
   * The DDL of the versions table, run before the versions are read. Leave it out when the
   * first step creates the table itself.
   */
  readonly tableSql?: string;
  /**
   * Run under a database-wide lock with these names, so instances booting together migrate
   * once. Without one, every statement must be safe to run twice at once
   * (`create ... if not exists`), and `retry` should cover the races that leaves.
   */
  readonly lock?: MigrationLockNames;
  /**
   * Which steps a run applies: those with no version row (`'unrecorded'`, the default), or
   * those after the highest version recorded (`'after-latest'`).
   */
  readonly pending?: 'unrecorded' | 'after-latest';
  /** `applied_at` as SQL (a database clock). Default: the app's `Date.now()`. */
  readonly appliedAtSql?: string;
  /** Statement errors worth another try: up to 5 attempts, 20 ms × attempt apart. */
  readonly retry?: (error: unknown) => boolean;
  /** Statement errors that mean the statement already took effect: skipped. */
  readonly skip?: (error: unknown) => boolean;
  /** The error a statement fails the run with, once retries are spent. Default: its own. */
  readonly statementError?: (error: unknown) => unknown;
  /**
   * Reading the applied versions: which errors mean "none applied" (version 0). Default
   * `'missing-table'`: any other error (no permission, a lost connection) is thrown.
   */
  readonly versionErrors?: 'missing-table' | 'any';
}
