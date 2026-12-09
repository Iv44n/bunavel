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
  /**
   * Roll back when the call it runs in (an HTTP request, a message, a resolver) was aborted
   * by the time it would commit, and don't start once it was. Default true. Set it to false
   * for work that must commit whatever the caller does: it then runs outside the call, as
   * in `runOutsideCall()`, and so do the transactions it starts in turn. Joined to a
   * transaction already open (a cancellable one), it commits or rolls back with that one.
   */
  cancellable?: boolean;
}

/** `@Transactional(options)`: which data source, plus the transaction options. */
export interface TransactionalOptions extends TransactionOptions {
  /** The data source's name. Default `'default'`. */
  dataSource?: string;
}
