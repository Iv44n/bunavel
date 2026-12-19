/** How `MigrationRunner.script()` writes the DDL for a migration tool. */
export interface MigrationScriptOptions {
  /** The version the database is at: only later steps are written (and no versions table). */
  readonly from?: number;
  /** `applied_at` in the version rows, as SQL. Default `0`. */
  readonly appliedAt?: string;
  /**
   * The conflict a version row ignores on Postgres and SQLite: `'version'` writes
   * `on conflict (version) do nothing` (the default), `'any'` writes `on conflict do nothing`.
   */
  readonly conflict?: 'version' | 'any';
}
