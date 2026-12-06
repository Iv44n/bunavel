/**
 * What a lock-protected method (or leader) gets: the key, the fencing token and a signal
 * that aborts with a LockLostError if the lease is lost.
 */
export interface LockContext {
  readonly key: string;
  /**
   * Greater than every token issued for this key before. Send it with each write the lock
   * protects and have the write refuse a token lower than the last one it accepted.
   */
  readonly fencingToken: number;
  /** Aborts (reason: LockLostError) when the lease is lost or released at shutdown. */
  readonly signal: AbortSignal;
}
