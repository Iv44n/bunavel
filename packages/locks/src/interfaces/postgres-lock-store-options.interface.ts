import type { SQL } from 'bun';

export interface PostgresLockStoreOptions {
  /** Table name, optionally schema-qualified. Default `'bunavel_locks'`. */
  table?: string;
  /**
   * Create the table and sequence on first use (and at boot under LocksModule). Default
   * true. Set false when migrations create them (`lockTableSql()`).
   */
  createTable?: boolean;
}

export interface PostgresLockStoreFactoryOptions extends PostgresLockStoreOptions {
  /** A Bun SQL client to use. Default: SqlModule's connection, else Bun's default `sql`. */
  sql?: SQL;
  /** A named SqlModule connection (`SqlModule.forRoot({ name })`). */
  connection?: string;
}
