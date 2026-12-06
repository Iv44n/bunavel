/**
 * What this package needs of a Drizzle database, whatever the driver: `transaction()` and the
 * client it was built on. `BunSQLDatabase`, `BunSQLiteDatabase` and drizzle-orm v1's
 * `BunMySqlDatabase` all fit, so the package works with any of them without importing one.
 */
export interface DrizzleDatabase {
  transaction(...args: never[]): unknown;
  readonly $client?: unknown;
}

/** A driver's `drizzle()`: `drizzle-orm/bun-sql`, `drizzle-orm/bun-sqlite` and so on. */
export type DrizzleFactory = (config: never) => DrizzleDatabase;

/** The transaction type of a database: the `tx` its `transaction()` callback receives. */
export type DrizzleTransactionOf<D> = D extends {
  transaction(fn: (tx: infer T) => never, ...rest: never[]): unknown;
}
  ? T
  : never;

/** The config a database's `transaction()` takes (isolation level, access mode...). */
export type DrizzleTransactionConfigOf<D> = D extends {
  transaction(fn: never, config?: infer C): unknown;
}
  ? C
  : never;

/** The database, or the transaction in progress: what `DrizzleTransactionHost.tx` returns. */
export type DrizzleClientOf<D> = D | DrizzleTransactionOf<D>;

/**
 * How a transaction relates to one already running (in the same host):
 * - `required` (default): join it, or start one.
 * - `nested`: a savepoint in it (rolls back alone), or start one.
 * - `requiresNew`: always a new transaction on its own connection (not on SQLite).
 */
export type Propagation = 'required' | 'nested' | 'requiresNew';
