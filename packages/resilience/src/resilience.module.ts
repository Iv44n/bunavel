import { Module, type DynamicModule, type ModuleImport, type Token } from '@bunavel/core';
import { boundToApp } from '@bunavel/core/internal';
import type { ResilienceModuleOptions } from './interfaces/resilience-module-options.interface';
import { RESILIENCE_OPTIONS } from './resilience.constants';
import { ResilienceExplorer } from './resilience.explorer';
import { ResilienceService } from './resilience.service';
import { resolveModuleOptions } from './utils/resolve-module-options';

const exports = [ResilienceService, RESILIENCE_OPTIONS];

@Module({})
export class ResilienceModule {
  /**
   *   ResilienceModule.forRoot({
   *     defaults: { timeout: '5s', retry: { attempts: 3 } },
   *     presets: { payments: { retry: { attempts: 2 }, timeout: '2s', circuitBreaker: {} } },
   *   })
   */
  static forRoot(options: ResilienceModuleOptions = {}): DynamicModule {
    const resolved = resolveModuleOptions(options);

    return {
      module: ResilienceModule,
      global: options.isGlobal ?? true,
      providers: [
        { provide: RESILIENCE_OPTIONS, useFactory: boundToApp(() => resolved) },
        ResilienceService,
        ResilienceExplorer,
      ],
      exports,
    };
  }

  /** Options from DI (config): `forRootAsync({ inject: [Config], useFactory: (c) => ({ ... }) })`. */
  static forRootAsync(options: {
    imports?: ModuleImport[];
    inject?: Token[];
    useFactory: (...deps: never[]) => ResilienceModuleOptions | Promise<ResilienceModuleOptions>;
    isGlobal?: boolean;
  }): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => ResilienceModuleOptions | Promise<ResilienceModuleOptions>;

    return {
      module: ResilienceModule,
      global: options.isGlobal ?? true,
      imports: options.imports ?? [],
      providers: [
        {
          provide: RESILIENCE_OPTIONS,
          inject: options.inject ?? [],
          useFactory: boundToApp(async (...deps: unknown[]) =>
            resolveModuleOptions(await factory(...deps)),
          ),
        },
        ResilienceService,
        ResilienceExplorer,
      ],
      exports,
    };
  }
}
