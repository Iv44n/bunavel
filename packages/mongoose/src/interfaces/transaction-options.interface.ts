import type mongoose from 'mongoose';

/**
 * How a transaction relates to one already running (in the same host):
 * - `required` (default): join it, or start one.
 * - `requiresNew`: always a new transaction, in a session of its own.
 *
 * MongoDB has no savepoints, so there is no `nested`.
 */
export type Propagation = 'required' | 'requiresNew';

/** The driver's transaction options: read and write concern, read preference... */
export type MongoTransactionOptions = NonNullable<
  Parameters<mongoose.Connection['transaction']>[1]
>;

/** `host.withTransaction(options, fn)` and `@Transactional(options)`. */
export interface TransactionOptions {
  /** How to relate to a transaction already running. Default `'required'` (join it). */
  propagation?: Propagation;
  /** Passed to the driver when a transaction starts. */
  options?: MongoTransactionOptions;
  /**
   * Abort the transaction when the call it runs in (an HTTP request, a message, a resolver)
   * was aborted by the time it would commit, and don't start once it was. Default true. Set
   * it to false for work that must commit whatever the caller does: it then runs outside the call, as
   * in `runOutsideCall()`, and so do the transactions it starts in turn. Joined to a
   * transaction already open (a cancellable one), it commits or rolls back with that one.
   */
  cancellable?: boolean;
}

/** `@Transactional(options)`: which connection, plus the transaction options. */
export interface TransactionalOptions extends TransactionOptions {
  /** The connection's name. Default `'default'`. */
  connection?: string;
}
