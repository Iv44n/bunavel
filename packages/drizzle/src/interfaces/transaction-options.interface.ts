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
}

/**
 * `@Transactional(options)`: which database, plus the transaction options. `config` is typed
 * by the database: `@Transactional<Db>({ config: { isolationLevel: 'serializable' } })`.
 */
export interface TransactionalOptions<C = never> extends TransactionOptions<C> {
  /** The database's name. Default `'default'`. */
  connection?: string;
}
