import { Module, type DynamicModule, type Token } from '@bunavel/core';
import { boundToApp } from '@bunavel/core/internal';
import type {
  LocksModuleAsyncOptions,
  LocksModuleOptions,
} from './interfaces/locks-module-options.interface';
import type { ResolvedLocksOptions } from './interfaces/resolved-locks-options.interface';
import { Locks } from './locks';
import { LOCKS_OPTIONS } from './locks.constants';
import { resolveOptions } from './utils/resolve-options';

/**
 * Distributed locks, with built-in stores:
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
      providers: [
        {
          provide: LOCKS_OPTIONS,
          inject: factory.inject,
          useFactory: boundToApp(factory.useFactory),
        },
        Locks,
      ],
      exports: [Locks, LOCKS_OPTIONS],
    };
  }
}
