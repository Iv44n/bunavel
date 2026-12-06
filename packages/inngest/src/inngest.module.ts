import { Module, type DynamicModule, type ModuleImport, type Token } from '@bunavel/core';
import { Inngest } from './inngest.client';
import { INNGEST_OPTIONS } from './inngest.constants';
import { providers } from './inngest.providers';
import { InngestRegistry } from './inngest.registry';
import type { Awaitable } from './inngest.types';
import type { InngestModuleOptions } from './interfaces/inngest-module-options.interface';

const exports = [Inngest, InngestRegistry, INNGEST_OPTIONS];

/**
 * Inngest for the whole app: `inject(Inngest)` anywhere to send events, and every
 * `@InngestFunction` method (plus `functions`) served at `path` (default `/api/inngest`).
 */
@Module({})
export class InngestModule {
  static forRoot(options: InngestModuleOptions): DynamicModule {
    return {
      module: InngestModule,
      global: true,
      providers: [{ provide: INNGEST_OPTIONS, useValue: options }, ...providers],
      exports,
    };
  }

  static forRootAsync(options: {
    imports?: ModuleImport[];
    inject?: Token[];
    useFactory: (...deps: never[]) => Awaitable<InngestModuleOptions>;
  }): DynamicModule {
    return {
      module: InngestModule,
      global: true,
      imports: options.imports ?? [],
      providers: [
        { provide: INNGEST_OPTIONS, useFactory: options.useFactory, inject: options.inject ?? [] },
        ...providers,
      ],
      exports,
    };
  }
}
