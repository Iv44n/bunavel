/** How `MigrationRunner.script()` writes the DDL for a migration tool. */
export interface MigrationScriptOptions {
  /** The version the database is at: only later steps are written (and no versions table). */
  readonly from?: number;
  /** `applied_at` in the version rows, as SQL. Default `0`. */
  readonly appliedAt?: string;
}
