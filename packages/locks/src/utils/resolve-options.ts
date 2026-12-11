import { appLogger } from '@bunavel/core/internal';
import { MemoryLockStore } from '../stores/memory.store';
import type { LocksModuleOptions } from '../interfaces/locks-module-options.interface';
import type { ResolvedLocksOptions } from '../interfaces/resolved-locks-options.interface';
import { MAX_TIMER_MS, defaultLogger } from '../locks.constants';
import { isLockStore, isLockStoreFactory } from './is-lock-store';
import { toMs } from './to-ms';

export function resolveOptions(options: LocksModuleOptions): ResolvedLocksOptions {
  if (typeof options !== 'object' || options === null)
    throw new TypeError('LocksModule: options must be an object');

  // The default memory store is created per app (by Locks), not shared by every app booted from this module.
  const store = options.store;

  if (store !== undefined && !isLockStore(store) && !isLockStoreFactory(store))
    throw new TypeError(
      'LocksModule: store must be a LockStore (acquire, renew, release) or a store factory such as postgresLockStore()',
    );

  if (
    (store === undefined || store instanceof MemoryLockStore) &&
    process.env.NODE_ENV === 'production' &&
    options.allowInMemoryStorage !== true
  ) {
    throw new Error(
      'LocksModule: the in-memory lock store only excludes callers within one process, so locks would not ' +
        'hold across instances. Configure a shared store (postgresLockStore() or redisLockStore()), or set ' +
        'allowInMemoryStorage: true if this app runs as a single instance.',
    );
  }

  const ttl = toMs(options.ttl ?? '30s', 'LocksModule ttl');

  // Renewals run every ttl / 3 on a timer.
  if (ttl / 3 > MAX_TIMER_MS)
    throw new RangeError(`LocksModule: ttl must be at most ${MAX_TIMER_MS * 3}ms, got ${ttl}`);

  return Object.freeze({
    store,
    ttl,
    storeTimeout: toMs(options.storeTimeout ?? '10s', 'LocksModule storeTimeout'),
    shutdownTimeout: toMs(options.shutdownTimeout ?? '10s', 'LocksModule shutdownTimeout', true),
    handoverGrace: toMs(options.handoverGrace ?? '1s', 'LocksModule handoverGrace', true),
    logger: options.logger ?? appLogger('bunavel:locks', defaultLogger),
  });
}
