import { Module, type DynamicModule } from 'bunavel';
import { LoggerModule, type LoggerModuleOptions } from 'bunavel/logger';
import { TelemetryModule, type TelemetryModuleOptions } from 'bunavel/telemetry';
import { CatsModule } from './cats/cats.module';

export interface AppOptions {
  telemetry?: TelemetryModuleOptions;
  logger?: LoggerModuleOptions;
}

@Module({})
export class AppModule {
  static forRoot({ telemetry = {}, logger = {} }: AppOptions = {}): DynamicModule {
    return {
      module: AppModule,
      imports: [
        // With both modules, every log line written inside a span carries traceId and spanId.
        LoggerModule.forRoot({ base: { service: 'cats' }, ...logger }),
        TelemetryModule.forRoot({ serviceName: 'cats', serviceVersion: '1.0.0', ...telemetry }),
        CatsModule,
      ],
    };
  }
}
