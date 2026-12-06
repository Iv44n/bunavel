import type { Duration } from '../locks.types';

export interface AcquireOptions {
  /** Lease length. Default: LocksModule's `ttl`. Renewed every `ttl / 3` while held. */
  ttl?: Duration;
  /** Keep retrying (with backoff) this long while the key is taken. Default 0: one try. */
  wait?: Duration;
  /** Stop waiting, including during a store call; acquire() rejects with its reason. */
  signal?: AbortSignal;
}
