import { Module, type DynamicModule } from 'bunavel';
import type { AppConfig } from './app-config';
import { APP_CONFIG } from './config.constants';

/** Makes the parsed configuration injectable everywhere as `APP_CONFIG`. */
@Module({})
export class ConfigModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: ConfigModule,
      global: true,
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG],
    };
  }
}
