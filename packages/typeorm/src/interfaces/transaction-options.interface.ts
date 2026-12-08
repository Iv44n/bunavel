/** A transaction isolation level, as TypeORM takes it. */
export type IsolationLevel =
  | 'READ UNCOMMITTED'
  | 'READ COMMITTED'
  | 'REPEATABLE READ'
  | 'SERIALIZABLE'
  | 'SNAPSHOT';

/**
 * How a transaction relates to one already running (in the same host):
 * - `required` (default): join it, or start one.
 * - `nested`: a savepoint in it (rolls back alone), or start one.
 * - `requiresNew`: always a new transaction on its own connection (not on SQLite).
 */
export type Propagation = 'required' | 'nested' | 'requiresNew';

/** `host.withTransaction(options, fn)` and `@Transactional(options)`. */
export interface TransactionOptions {
  /** How to relate to a transaction already running. Default `'required'` (join it). */
  propagation?: Propagation;
  /** The isolation level of a transaction that starts here: `'SERIALIZABLE'`... */
  isolationLevel?: IsolationLevel;
}

/** `@Transactional(options)`: which data source, plus the transaction options. */
export interface TransactionalOptions extends TransactionOptions {
  /** The data source's name. Default `'default'`. */
  dataSource?: string;
}
