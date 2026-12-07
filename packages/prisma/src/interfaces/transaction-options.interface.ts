import type { PrismaTransactionConfig, Propagation } from '../prisma.types';

/** `host.withTransaction(options, fn)` and `@Transactional(options)`. */
export interface TransactionOptions {
  /** How to relate to a transaction already running. Default `'required'` (join it). */
  propagation?: Propagation;
  /**
   * Passed to `$transaction(fn, config)` when a transaction starts: `isolationLevel`,
   * `maxWait`, `timeout`.
   */
  config?: PrismaTransactionConfig;
}

/** `@Transactional(options)`: which client, plus the transaction options. */
export interface TransactionalOptions extends TransactionOptions {
  /** The client's name. Default `'default'`. */
  connection?: string;
}
