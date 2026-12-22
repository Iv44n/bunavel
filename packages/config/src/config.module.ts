import { Module, type DynamicModule } from '@bunavel/core';
import { configProvider } from './config-provider';
import type { ConfigModuleOptions } from './interfaces/config-module-options.interface';

@Module({})
export class ConfigModule {
  static forRoot(options: ConfigModuleOptions): DynamicModule {
    const env = options.env ?? process.env;
    // One provider per class, so a testing override of one config skips its validation.
    const providers = options.load.map((cls) => configProvider(cls, env, options.formatIssue));

    return {
      module: ConfigModule,
      global: options.global ?? true,
      providers,
      exports: options.load,
    };
  }
}
