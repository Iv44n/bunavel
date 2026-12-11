import { Module, type DynamicModule, type Token } from '@bunavel/core';
import { boundToApp } from '@bunavel/core/internal';
import type {
  OutboxModuleAsyncOptions,
  OutboxModuleOptions,
} from './interfaces/outbox-module-options.interface';
import type { ResolvedOutboxOptions } from './interfaces/resolved-outbox-options.interface';
import { OUTBOX_EXPORTS, outboxProviders } from './outbox.providers';
import { resolveOptions } from './utils/resolve-options';

/**
 * The transactional outbox, on Bun.sql:
 *
 *   OutboxModule.forRoot({ publishers: { jobs: queuePublisher({ queue: 'jobs' }) } }),
 *
 * Global: `inject(Outbox)` to add messages in a transaction, `inject(OutboxInbox)` on the
 * consuming side, `@OnOutboxMessage` on any singleton provider.
 */
@Module({})
export class OutboxModule {
  static forRoot(options: OutboxModuleOptions = {}): DynamicModule {
    // Validated now, so a bad option fails where forRoot() is called.
    const resolved = resolveOptions(options);

    return OutboxModule.build({ useFactory: () => resolved });
  }

  static forRootAsync(options: OutboxModuleAsyncOptions): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => OutboxModuleOptions | Promise<OutboxModuleOptions>;

    return {
      ...OutboxModule.build({
        inject: options.inject,
        useFactory: async (...deps: unknown[]) => resolveOptions(await factory(...deps)),
      }),
      imports: options.imports,
    };
  }

  private static build(factory: {
    useFactory: (...deps: never[]) => ResolvedOutboxOptions | Promise<ResolvedOutboxOptions>;
    inject?: Token[];
  }): DynamicModule {
    return {
      module: OutboxModule,
      global: true,
      providers: outboxProviders({
        inject: factory.inject,
        useFactory: boundToApp(factory.useFactory),
      }),
      exports: [...OUTBOX_EXPORTS],
    };
  }
}
