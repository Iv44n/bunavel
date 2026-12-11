import { Module, type DynamicModule } from '@bunavel/core';
import type { ConfiguresMiddleware, MiddlewareConsumer } from '@bunavel/http';
import type {
  SessionModuleAsyncOptions,
  SessionModuleOptions,
} from './interfaces/module-options.interface';
import { SESSION_OPTIONS } from './session.constants';
import { SessionManager } from './session-manager';
import { SessionMiddleware } from './session.middleware';
import { SessionService } from './session.service';
import { SessionUpgradeGuard } from './session-upgrade.guard';
import { resolveOptions } from './utils/resolve-options';

const providers = [SessionManager, SessionService, SessionMiddleware, SessionUpgradeGuard];
const exports = [SESSION_OPTIONS, ...providers];

/**
 * Server-side sessions in a signed cookie. Global: `SessionService` and `SessionManager` are
 * injectable everywhere, and every route gets `session(ctx)`.
 *
 *   SessionModule.forRoot({ secret: env.SESSION_SECRET, store: redisStore(), ttl: hours(12) })
 */
@Module({})
export class SessionModule implements ConfiguresMiddleware {
  static forRoot(options: SessionModuleOptions): DynamicModule {
    const resolved = resolveOptions(options);

    return {
      module: SessionModule,
      global: true,
      providers: [{ provide: SESSION_OPTIONS, useValue: resolved }, ...providers],
      exports,
    };
  }

  /** Options from other providers (a config service holding the secrets). */
  static forRootAsync(options: SessionModuleAsyncOptions): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => SessionModuleOptions | Promise<SessionModuleOptions>;

    return {
      module: SessionModule,
      global: true,
      imports: options.imports ?? [],
      providers: [
        {
          provide: SESSION_OPTIONS,
          inject: options.inject ?? [],
          useFactory: async (...deps: unknown[]) => resolveOptions(await factory(...deps)),
        },
        ...providers,
      ],
      exports,
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(SessionMiddleware).forRoutes('*');
  }
}
