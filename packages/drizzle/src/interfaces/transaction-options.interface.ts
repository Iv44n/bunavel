import type { Propagation } from '../drizzle.types';

/** `host.withTransaction(options, fn)` and `@Transactional(options)`. */
export interface TransactionOptions<C = unknown> {
  /** How to relate to a transaction already running. Default `'required'` (join it). */
  propagation?: Propagation;
  /**
   * Passed to Drizzle's `transaction(fn, config)` when a transaction starts: an isolation
   * level, access mode and so on, as the driver takes them.
   */
  config?: C;
  /**
   * Roll back when the call it runs in (an HTTP request, a message, a resolver) was aborted
   * by the time it would commit, and don't start once it was. Default true. Set it to false
   * for work that must commit whatever the caller does: it then runs outside the call, as
   * in `runOutsideCall()`, and so do the transactions it starts in turn. Joined to a
   * transaction already open (a cancellable one), it commits or rolls back with that one.
   */
  cancellable?: boolean;
}

/**
 * `@Transactional(options)`: which database, plus the transaction options. `config` is typed
 * by the database: `@Transactional<Db>({ config: { isolationLevel: 'serializable' } })`.
 */
export interface TransactionalOptions<C = never> extends TransactionOptions<C> {
  /** The database's name. Default `'default'`. */
  connection?: string;
}
