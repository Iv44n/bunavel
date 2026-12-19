/**
 * The names of a store's database-wide migration lock: Postgres takes
 * `pg_advisory_xact_lock(hashtext(postgres))`, MySQL `GET_LOCK(mysql, 60)`. SQLite needs no
 * name: `BEGIN IMMEDIATE` holds its one write lock.
 */
export interface MigrationLockNames {
  readonly postgres: string;
  readonly mysql: string;
}
