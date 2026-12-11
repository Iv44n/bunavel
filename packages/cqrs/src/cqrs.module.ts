import { inject, Module, ModuleRef, type DynamicModule } from '@bunavel/core';
import { CommandBus } from './command-bus';
import { CQRS_OPTIONS } from './cqrs.constants';
import { CqrsExplorer } from './cqrs.explorer';
import { EventBus } from './event-bus';
import { EventPublisher } from './event-publisher';
import type { CqrsModuleOptions } from './interfaces/cqrs-module-options.interface';
import { QueryBus } from './query-bus';
import { UnhandledExceptionBus } from './unhandled-exception-bus';

/**
 * Built before the importing module's providers. Imported as `CqrsModule` rather than
 * `CqrsModule.forRoot()`, the module would provide nothing, and the first
 * inject(CommandBus) would fail far from the cause: this names it instead.
 */
class CqrsSetupCheck {
  constructor() {
    // A plain import next to a forRoot() elsewhere in the app is fine: forRoot() is global.
    const configured = inject(ModuleRef).container.modules.some((m) => m.records.has(CQRS_OPTIONS));

    if (!configured)
      throw new Error(
        'CqrsModule was imported without forRoot(): use imports: [CqrsModule.forRoot()] ' +
          '(once, usually in the root module; it is global)',
      );
  }
}

@Module({ providers: [CqrsSetupCheck] })
export class CqrsModule {
  /**
   * Global: `inject(CommandBus)`, `QueryBus`, `EventBus`, `EventPublisher` and
   * `UnhandledExceptionBus` anywhere; handlers and sagas on any module's providers.
   */
  static forRoot(options: CqrsModuleOptions = {}): DynamicModule {
    return {
      module: CqrsModule,
      global: true,
      providers: [
        { provide: CQRS_OPTIONS, useValue: options },
        UnhandledExceptionBus,
        CommandBus,
        QueryBus,
        EventBus,
        EventPublisher,
        CqrsExplorer,
      ],
      exports: [CommandBus, QueryBus, EventBus, EventPublisher, UnhandledExceptionBus],
    };
  }
}
