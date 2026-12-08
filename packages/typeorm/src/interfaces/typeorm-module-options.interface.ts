import type { DataSourceOptions } from 'typeorm';

/** What this module adds to TypeORM's `DataSourceOptions`. */
export interface TypeOrmExtraOptions {
  /**
   * Name a second data source; inject it with `getDataSourceToken(name)`, and register its
   * entities with `forFeature(entities, name)`. Default `'default'`.
   */
  name?: string;
  /**
   * Add every entity registered with `forFeature()` for this data source to `entities`, so
   * they needn't be listed twice. Default false.
   */
  autoLoadEntities?: boolean;
  /** Times to retry `initialize()` at boot before failing. Default 0. */
  retryAttempts?: number;
  /** ms between those retries. Default 3000. */
  retryDelay?: number;
  /** Build the data source without initializing it; call `initialize()` yourself. */
  manualInitialization?: boolean;
  /**
   * SQLite only: how long a transaction (or a write from outside it) may wait, in ms, for its
   * turn on the one connection before it fails with `AcquireTimeoutError`, naming the data
   * source. A transaction that awaits work running in another async context (which waits for
   * the transaction's turn) would otherwise wait for itself forever. Default 30000;
   * `Infinity` waits as long as it takes.
   */
  acquireTimeout?: number;
}

/**
 * `TypeOrmModule.forRoot()` options: TypeORM's `DataSourceOptions` plus this module's. With
 * `type: 'better-sqlite3'` and no `driver`, the data source runs on bun:sqlite
 * (`BunSqliteDriver`).
 */
export type TypeOrmModuleOptions = DataSourceOptions & TypeOrmExtraOptions;
