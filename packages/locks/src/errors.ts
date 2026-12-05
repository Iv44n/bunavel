/** Base class of every error this package throws. None carries an HTTP status. */
export class LocksError extends Error {
  override name = 'LocksError';
}

/** `withLock()` could not take the lock within `wait`. */
export class LockNotAcquiredError extends LocksError {
  override name = 'LockNotAcquiredError';
  constructor(
    readonly key: string,
    readonly waitMs: number,
  ) {
    super(
      waitMs > 0
        ? `Lock "${key}" is held elsewhere; still taken after waiting ${waitMs}ms`
        : `Lock "${key}" is held elsewhere`,
    );
  }
}

/**
 * How a lock's loss was noticed:
 * - `'renewal'`: the store refused a renewal (the lease had expired and may be someone else's).
 * - `'deadline'`: `ttl` passed without a confirmed renewal (the store was unreachable or slow).
 * - `'shutdown'`: the application closed while the lock was still held, and released it.
 * - `'error'`: a leader stepped down because its `onLeadershipAcquired` hook threw.
 */
export type LockLossCause = 'renewal' | 'deadline' | 'shutdown' | 'error';

/** The reason a lock's `signal` aborts with: the lock is no longer yours. */
export class LockLostError extends LocksError {
  override name = 'LockLostError';
  constructor(
    readonly key: string,
    readonly fencingToken: number,
    readonly detectedBy: LockLossCause,
  ) {
    super(
      detectedBy === 'shutdown'
        ? `Lock "${key}" (token ${fencingToken}) was released because the application is shutting down`
        : detectedBy === 'error'
          ? `Lock "${key}" (token ${fencingToken}) was given up: onLeadershipAcquired threw`
          : detectedBy === 'renewal'
            ? `Lock "${key}" (token ${fencingToken}) was lost: the store refused its renewal`
            : `Lock "${key}" (token ${fencingToken}) was lost: its ttl passed without a confirmed renewal`,
    );
  }
}

/** A store call did not answer within `storeTimeout`. */
export class LockStoreTimeoutError extends LocksError {
  override name = 'LockStoreTimeoutError';
  constructor(
    readonly key: string,
    readonly method: 'acquire' | 'renew' | 'release' | 'init',
    readonly timeoutMs: number,
  ) {
    super(`Lock store ${method}("${key}") did not answer within ${timeoutMs}ms`);
  }
}
