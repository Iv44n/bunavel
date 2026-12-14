import { Module, type DynamicModule } from 'bunavel';
import { ConfigModule, type Env } from 'bunavel/config';
import { configClasses } from './config';
import { SettingsModule } from './settings/settings.module';

@Module({})
export class AppModule {
  /** Validates `env`: process.env by default, with Bun's .env files already loaded into it. */
  static forRoot(env: Env = process.env): DynamicModule {
    return {
      module: AppModule,
      imports: [ConfigModule.forRoot({ load: configClasses, env }), SettingsModule],
    };
  }
}
