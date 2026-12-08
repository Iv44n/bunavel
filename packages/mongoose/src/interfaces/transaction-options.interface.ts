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
}

/** `@Transactional(options)`: which connection, plus the transaction options. */
export interface TransactionalOptions extends TransactionOptions {
  /** The connection's name. Default `'default'`. */
  connection?: string;
}
