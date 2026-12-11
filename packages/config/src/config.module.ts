import { Module, type DynamicModule } from '@bunavel/core';
import type { Provider } from '@bunavel/core';
import type { ConfigModuleOptions } from './interfaces/config-module-options.interface';
import { loadConfig } from './load-config';

@Module({})
export class ConfigModule {
  static forRoot(options: ConfigModuleOptions): DynamicModule {
    const env = options.env ?? process.env;
    // One factory per class, so a testing override of one config skips its validation.
    const providers: Provider[] = options.load.map((cls) => ({
      provide: cls,
      useFactory: () => loadConfig(cls, env, options.formatIssue),
    }));

    return {
      module: ConfigModule,
      global: options.global ?? true,
      providers,
      exports: options.load,
    };
  }
}
