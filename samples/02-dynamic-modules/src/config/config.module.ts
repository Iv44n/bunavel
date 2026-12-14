import { Module, type DynamicModule, type ModuleImport, type Token } from 'bunavel';
import { ConfigService } from './config.service';
import { CONFIG_OPTIONS, type ConfigOptions } from './interfaces/config-options.interface';

export interface ConfigAsyncOptions {
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (...deps: never[]) => ConfigOptions | Promise<ConfigOptions>;
  global?: boolean;
}

// The static part every registration shares: the service, exported.
@Module({
  providers: [ConfigService],
  exports: [ConfigService],
})
export class ConfigModule {
  /** Options known up front. Global by default, so feature modules needn't import it. */
  static forRoot(options: ConfigOptions & { global?: boolean }): DynamicModule {
    return {
      module: ConfigModule,
      global: options.global ?? true,
      providers: [{ provide: CONFIG_OPTIONS, useValue: options }],
    };
  }

  /** Options computed by a factory that can inject providers from `imports`. */
  static forRootAsync(options: ConfigAsyncOptions): DynamicModule {
    return {
      module: ConfigModule,
      global: options.global ?? true,
      imports: options.imports ?? [],
      providers: [
        { provide: CONFIG_OPTIONS, useFactory: options.useFactory, inject: options.inject ?? [] },
      ],
    };
  }
}
