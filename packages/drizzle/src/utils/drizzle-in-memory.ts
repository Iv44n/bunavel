import { Database } from 'bun:sqlite';
import type { DrizzleDatabase, DrizzleFactory } from '../drizzle.types';
import { guardSqliteTransaction } from './guard-sqlite-transaction';
import { loadDriver } from './load-driver';
import { markOwnership } from './ownership';
import { transactionAware } from './transaction-aware-db';

export interface DrizzleInMemoryOptions {
  schema?: Record<string, unknown>;
  relations?: unknown;
  casing?: 'snake_case' | 'camelCase';
  /** Default: `drizzle-orm/bun-sqlite`'s. */
  drizzle?: DrizzleFactory;
  /** Runs on the raw bun:sqlite Database first: create your tables here. */
  setup?: (client: Database) => void;
}

/**
 * A fresh in-memory SQLite database (bun:sqlite) for tests, closed with the app. Swap it in
 * for a database whose schema is SQLite:
 *
 *   await Test.createTestingModule(AppModule)
 *     .overrideProvider(getDrizzleToken())
 *     .useFactory(() => drizzleInMemory({ schema, setup: (db) => db.run(DDL) }))
 *     .compile();
 *
 * Like the database it replaces, it follows the module's transactions (`@Transactional()`):
 * see `transactionAware()`.
 *
 * Drizzle tables are per dialect (`sqliteTable`, `pgTable`), so this doesn't stand in for a
 * Postgres database: test those against Postgres.
 */
export async function drizzleInMemory<D = DrizzleDatabase>(
  options: DrizzleInMemoryOptions = {},
): Promise<D> {
  const { drizzle, setup, ...config } = options;
  const client = new Database(':memory:');

  setup?.(client);
  const factory = (drizzle ?? (await loadDriver('bun-sqlite', 'drizzleInMemory()'))) as unknown as (
    config: Record<string, unknown>,
  ) => DrizzleDatabase;
  const db = factory({ ...config, client });

  markOwnership(db, { owned: true, closeTimeout: 0 });
  guardSqliteTransaction(db, 'drizzleInMemory');

  return transactionAware(db) as D;
}
