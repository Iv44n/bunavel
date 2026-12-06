import { Module, type DynamicModule, type ModuleImport, type Token } from '@bunavel/core';
import type { ThrottlerModuleOptions } from './interfaces/throttler-module-options.interface';
import type { ThrottlerOptions } from './interfaces/throttler-options.interface';
import { ThrottlerStorage } from './storage/throttler.storage';
import { THROTTLER_OPTIONS } from './throttler.constants';
import { ThrottlerGuard } from './throttler.guard';
import { storageProvider } from './throttler.providers';
import type { Awaitable } from './throttler.types';
import { resolveOptions } from './utils/resolve-options.util';

const exports = [THROTTLER_OPTIONS, ThrottlerStorage, ThrottlerGuard];

/**
 * Rate limiting, as in @nestjs/throttler. Global: ThrottlerGuard, the store and the options
 * are injectable everywhere. Turn it on with `app.useGlobalGuards(ThrottlerGuard)`.
 *
 *   ThrottlerModule.forRoot([
 *     { name: 'short', ttl: seconds(1), limit: 3 },
 *     { name: 'long', ttl: minutes(1), limit: 100 },
 *   ])
 */
@Module({})
export class ThrottlerModule {
  static forRoot(options: ThrottlerModuleOptions | ThrottlerOptions[]): DynamicModule {
    const resolved = resolveOptions(options);
    return {
      module: ThrottlerModule,
      global: true,
      providers: [
        { provide: THROTTLER_OPTIONS, useValue: resolved },
        storageProvider,
        ThrottlerGuard,
      ],
      exports,
    };
  }

  /**
   * Options from other providers, e.g. a Redis store:
   *
   *   ThrottlerModule.forRootAsync({
   *     inject: [Redis],
   *     useFactory: (redis: Redis) => ({ throttlers: [...], storage: new RedisThrottlerStorage(redis) }),
   *   })
   */
  static forRootAsync(options: {
    imports?: ModuleImport[];
    inject?: Token[];
    useFactory: (...deps: never[]) => Awaitable<ThrottlerModuleOptions | ThrottlerOptions[]>;
  }): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => Awaitable<ThrottlerModuleOptions | ThrottlerOptions[]>;
    return {
      module: ThrottlerModule,
      global: true,
      imports: options.imports ?? [],
      providers: [
        {
          provide: THROTTLER_OPTIONS,
          inject: options.inject ?? [],
          useFactory: async (...deps: unknown[]) => resolveOptions(await factory(...deps)),
        },
        storageProvider,
        ThrottlerGuard,
      ],
      exports,
    };
  }
}
