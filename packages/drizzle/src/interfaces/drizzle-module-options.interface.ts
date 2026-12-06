import type { Database } from 'bun:sqlite';
import type { SQL } from 'bun';
import type { DrizzleDatabase, DrizzleFactory } from '../drizzle.types';

/** Where the database's connection comes from. Give exactly one. */
export interface DrizzleConnectionSource {
  /**
   * A URL or Bun.sql options: `postgres://...`, `mysql://...` (drizzle-orm v1), `sqlite://...`,
   * `:memory:`, or `{ adapter: 'sqlite', filename }` (v1). The module opens the client, so it
   * owns it and closes it on shutdown. A SQLite client it opens gets `safeIntegers: true`
   * unless you set it, as Drizzle's driver requires.
   */
  connection?: string | SQL.Options;
  /** A client you opened (`new SQL(...)`, `new Database(...)` from bun:sqlite). Borrowed. */
  client?: SQL | Database;
  /**
   * A `@bunavel/sql` connection to share, so the app has one pool: `true` or `'default'` for
   * `SqlModule.forRoot()`'s, or the `name` of another. Borrowed: SqlModule closes it. A SQLite
   * one needs drizzle-orm v1 and `safeIntegers: true` on the SqlModule connection.
   */
  sql?: true | string;
  /** A database you built with `drizzle()` yourself (Nest's `db`). Borrowed. */
  db?: DrizzleDatabase;
}

/** `DrizzleModule.forRoot()` options. Unknown keys are refused. */
export interface DrizzleModuleOptions extends DrizzleConnectionSource {
  /** Name a second database; inject it with `getDrizzleToken(name)`. Default `'default'`. */
  name?: string;
  /**
   * The driver's `drizzle()` (`drizzle-orm/bun-sql`, `drizzle-orm/bun-sqlite`, and on
   * drizzle-orm v1 `drizzle-orm/bun-sql/mysql` or `/sqlite`). Default: picked from the client:
   * bun:sqlite's `Database` gets `bun-sqlite`, a Bun.sql client the `bun-sql` driver of its
   * adapter.
   */
  drizzle?: DrizzleFactory;
  /** Your tables and relations (drizzle-orm 0.x): types `db.query`. */
  schema?: Record<string, unknown>;
  /** `defineRelations()` result (drizzle-orm v1). */
  relations?: unknown;
  /** Log queries: `true` for Drizzle's logger, or your own `{ logQuery(query, params) }`. */
  logger?: boolean | { logQuery(query: string, params: unknown[]): void };
  /** Map camelCase keys to snake_case columns, or back. */
  casing?: 'snake_case' | 'camelCase';
  /** Any other `drizzle()` option (a cache, `jit`...), passed through as is. */
  config?: Record<string, unknown>;
  /**
   * Close the client on shutdown. Default: true for `connection` (the module opened it), false
   * otherwise. Refused with `sql` (SqlModule closes its own connections).
   */
  autoCloseConnection?: boolean;
  /**
   * bun:sqlite only: how long a transaction may wait, in ms, for its turn on the one connection
   * before it fails naming the database. Default: as long as it takes.
   */
  acquireTimeout?: number;
  /** Seconds to wait for in-flight queries when closing a Bun.sql client. Default 5. */
  closeTimeout?: number;
  /**
   * Run `select 1` at boot on a client the module opens (`connection`), so a bad URL fails
   * startup rather than the first query. Default true.
   */
  verifyConnection?: boolean;
}
