import { Module, type DynamicModule } from '@bunavel/core';
import { I18nRuntime } from './i18n-runtime';
import { I18N_OPTIONS, I18N_RUNTIME } from './i18n.constants';
import { I18nService } from './i18n.service';
import type {
  I18nModuleAsyncOptions,
  I18nModuleOptions,
} from './interfaces/module-options.interface';

const exports = [I18N_OPTIONS, I18nService];

/**
 * Translations. Global: `inject(I18nService)` anywhere. Catalogs load (and compile) at boot;
 * a call's language is resolved the first time it translates, so routes that never do pay
 * nothing.
 *
 *   I18nModule.forRoot({
 *     fallbackLanguage: 'en',
 *     loader: new FileLoader({ path: 'locales', watch: process.env.NODE_ENV !== 'production' }),
 *     resolvers: [new QueryResolver(['lang']), new CookieResolver(), new AcceptLanguageResolver()],
 *     typesOutputPath: 'src/i18n.generated.d.ts',
 *   })
 */
@Module({})
export class I18nModule {
  static forRoot(options: I18nModuleOptions): DynamicModule {
    return {
      module: I18nModule,
      global: true,
      providers: [
        { provide: I18N_OPTIONS, useValue: options },
        { provide: I18N_RUNTIME, useFactory: () => I18nRuntime.create(options) },
        I18nService,
      ],
      exports,
    };
  }

  /** Options from other providers (a config service). */
  static forRootAsync(options: I18nModuleAsyncOptions): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => I18nModuleOptions | Promise<I18nModuleOptions>;

    return {
      module: I18nModule,
      global: true,
      imports: options.imports ?? [],
      providers: [
        {
          provide: I18N_OPTIONS,
          inject: options.inject ?? [],
          useFactory: (...deps: unknown[]) => factory(...deps),
        },
        {
          provide: I18N_RUNTIME,
          inject: [I18N_OPTIONS],
          useFactory: (resolved: I18nModuleOptions) => I18nRuntime.create(resolved),
        },
        I18nService,
      ],
      exports,
    };
  }
}
