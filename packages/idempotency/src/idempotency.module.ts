import { Module, type DynamicModule } from '@bunavel/core';
import type { ConfiguresMiddleware, MiddlewareConsumer } from '@bunavel/http';
import { IDEMPOTENCY_OPTIONS } from './idempotency.constants';
import { IdempotencyInterceptor } from './idempotency.interceptor';
import { IdempotencyKeeper } from './idempotency-keeper';
import { IdempotencyLate } from './idempotency-late';
import { IdempotencyMiddleware } from './idempotency.middleware';
import type {
  IdempotencyModuleAsyncOptions,
  IdempotencyModuleOptions,
} from './interfaces/module-options.interface';
import { IdempotencyStorage } from './stores/idempotency-storage';
import { resolveOptions } from './utils/resolve-options';

const providers = [
  IdempotencyStorage,
  IdempotencyKeeper,
  IdempotencyLate,
  IdempotencyInterceptor,
  IdempotencyMiddleware,
];
const exports = [IDEMPOTENCY_OPTIONS, ...providers];

/**
 * Idempotency keys for HTTP routes (the IETF Idempotency-Key header). Global: the store and
 * the interceptor are injectable everywhere. Mark routes with `@Idempotent()`, or cover every
 * POST and PATCH with `app.useGlobalInterceptors(IdempotencyInterceptor)`.
 *
 *   IdempotencyModule.forRoot({ store: redisStore(), ttl: hours(24) })
 */
@Module({})
export class IdempotencyModule implements ConfiguresMiddleware {
  static forRoot(options: IdempotencyModuleOptions = {}): DynamicModule {
    const resolved = resolveOptions(options);

    return {
      module: IdempotencyModule,
      global: true,
      providers: [{ provide: IDEMPOTENCY_OPTIONS, useValue: resolved }, ...providers],
      exports,
    };
  }

  /** Options from other providers (a config service). */
  static forRootAsync(options: IdempotencyModuleAsyncOptions): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => IdempotencyModuleOptions | Promise<IdempotencyModuleOptions>;

    return {
      module: IdempotencyModule,
      global: true,
      imports: options.imports ?? [],
      providers: [
        {
          provide: IDEMPOTENCY_OPTIONS,
          inject: options.inject ?? [],
          useFactory: async (...deps: unknown[]) => resolveOptions(await factory(...deps)),
        },
        ...providers,
      ],
      exports,
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(IdempotencyMiddleware).forRoutes('*');
  }
}
