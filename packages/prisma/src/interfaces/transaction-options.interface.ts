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
  /**
   * Roll back when the call it runs in (an HTTP request, a message, a resolver) was aborted
   * by the time it would commit, and don't start once it was. Default true. Set it to false
   * for work that must commit whatever the caller does: it then runs outside the call, as
   * in `runOutsideCall()`, and so do the transactions it starts in turn. Joined to a
   * transaction already open (a cancellable one), it commits or rolls back with that one.
   */
  cancellable?: boolean;
}

/** `@Transactional(options)`: which client, plus the transaction options. */
export interface TransactionalOptions extends TransactionOptions {
  /** The client's name. Default `'default'`. */
  connection?: string;
}
