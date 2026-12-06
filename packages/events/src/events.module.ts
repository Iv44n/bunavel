import { Module, type DynamicModule } from '@bunavel/core';
import { EventEmitter } from './event-emitter';
import { EventsExplorer } from './events.explorer';
import type { EventsModuleOptions } from './interfaces/events-module-options.interface';

@Module({})
export class EventsModule {
  /** Global: `inject(EventEmitter)` anywhere, and `@OnEvent` on any singleton. */
  static forRoot(options: EventsModuleOptions = {}): DynamicModule {
    return {
      module: EventsModule,
      global: true,
      providers: [
        { provide: EventEmitter, useFactory: () => new EventEmitter(options) },
        EventsExplorer,
      ],
      exports: [EventEmitter],
    };
  }
}
