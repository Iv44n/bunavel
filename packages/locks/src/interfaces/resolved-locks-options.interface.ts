import type { LockStore, LockStoreFactory } from './lock-store.interface';
import type { LocksLogger } from './locks-logger.interface';

/** Options after validation, as the Locks service reads them: `inject(LOCKS_OPTIONS)`. */
export interface ResolvedLocksOptions {
  /** Undefined: a new in-memory store per app. */
  readonly store: LockStore | LockStoreFactory | undefined;
  readonly ttl: number;
  readonly storeTimeout: number;
  readonly shutdownTimeout: number;
  readonly handoverGrace: number;
  readonly logger: LocksLogger;
}
