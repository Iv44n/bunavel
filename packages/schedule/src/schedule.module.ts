import { Module, type DynamicModule } from '@bunavel/core';
import type { ScheduleModuleOptions } from './interfaces/schedule-module-options.interface';
import { ScheduleExplorer } from './schedule.explorer';
import { SchedulerRegistry } from './scheduler.registry';

@Module({})
export class ScheduleModule {
  static forRoot(options: ScheduleModuleOptions = {}): DynamicModule {
    return {
      module: ScheduleModule,
      global: true,
      providers: [
        {
          provide: SchedulerRegistry,
          useFactory: () => {
            const registry = new SchedulerRegistry();

            if (options.logger) registry.logger = options.logger;

            if (options.shutdownTimeout !== undefined)
              registry.shutdownTimeout = options.shutdownTimeout;

            return registry;
          },
        },
        ScheduleExplorer,
      ],
      exports: [SchedulerRegistry],
    };
  }
}
