import { Module, type DynamicModule, type ModuleImport, type Token } from '@bunavel/core';
import { MAX_TIMER_MS, toMs, type Duration } from './duration';
import type { LocksLogger } from './lock';
import { LOCKS_OPTIONS, Locks, defaultLogger, type ResolvedLocksOptions } from './locks';
import {
  MemoryLockStore,
  isLockStore,
  isLockStoreFactory,
  type LockStore,
  type LockStoreFactory,
} from './store';

export interface LocksModuleOptions {
  /**
   * Where leases live, shared by every instance: `postgresLockStore()`, `redisLockStore()`,
   * or your own LockStore. Default: an in-memory store, which only excludes callers within
   * one process, and is refused in production (NODE_ENV=production) unless
   * `allowInMemoryStorage` is set.
   */
  store?: LockStore | LockStoreFactory;
  /** Default lease length. Default `'30s'`. Leases renew every `ttl / 3`. */
  ttl?: Duration;
  /** Max wait for one store call (acquire, renew, release). Default `'10s'`. */
  storeTimeout?: Duration;
  /** Allow the in-memory store when NODE_ENV=production (one instance only). */
  allowInMemoryStorage?: boolean;
  /** Max wait on shutdown for lock-decorated calls still running. Default `'10s'`. */
  shutdownTimeout?: Duration;
  /**
   * On shutdown, an `@OnOneInstance` lease whose call started less than this long ago is
   * kept until then, so other instances skip the same tick instead of re-running it.
   * Default `'1s'`; 0 hands it back at once.
   */
  handoverGrace?: Duration;
  /** Where skips (debug), lost locks (warn) and hook failures (error) go. Default: console. */
  logger?: LocksLogger;
}

export interface LocksModuleAsyncOptions {
  /** Modules whose exports the factory needs (Nest's forRootAsync convention). */
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (...deps: never[]) => LocksModuleOptions | Promise<LocksModuleOptions>;
}

function resolveOptions(options: LocksModuleOptions): ResolvedLocksOptions {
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
    logger: options.logger ?? defaultLogger,
  });
}

/**
 * Distributed locks, as in `@nestjs/locks`, with built-in stores:
 *
 *   LocksModule.forRoot({ store: postgresLockStore() }),   // or redisLockStore()
 *
 * Global: `inject(Locks)` anywhere; `@OnOneInstance`, `@WithoutOverlapping` and
 * `@LeaderElection` work on any singleton provider.
 */
@Module({})
export class LocksModule {
  static forRoot(options: LocksModuleOptions = {}): DynamicModule {
    // Validated now, so a bad option fails where forRoot() is called.
    const resolved = resolveOptions(options);
    return LocksModule.build({ useFactory: () => resolved });
  }

  static forRootAsync(options: LocksModuleAsyncOptions): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => LocksModuleOptions | Promise<LocksModuleOptions>;
    return {
      ...LocksModule.build({
        inject: options.inject,
        useFactory: async (...deps: unknown[]) => resolveOptions(await factory(...deps)),
      }),
      imports: options.imports,
    };
  }

  private static build(factory: {
    useFactory: (...deps: never[]) => ResolvedLocksOptions | Promise<ResolvedLocksOptions>;
    inject?: Token[];
  }): DynamicModule {
    return {
      module: LocksModule,
      global: true,
      providers: [{ provide: LOCKS_OPTIONS, ...factory }, Locks],
      exports: [Locks, LOCKS_OPTIONS],
    };
  }
}
