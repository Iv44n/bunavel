import type { ModuleImport, ModuleRef } from '@bunavel/core';
import type { Container } from '@bunavel/core/internal';
import { BunavelCoreModule } from './bunavel-core.module';
import { GlobalEnhancers } from './application/global-enhancers';
import { ErrorMappers } from './http/error-mapping/error-mappers';
import { SHUTDOWN_CONTROLLER, SHUTDOWN_SIGNAL } from './shutdown/shutdown.constants';
import { requireBun } from './utils/require-bun';
import { singleton } from './utils/singleton';
import { WsServer } from './ws/server';

/**
 * Scan `root` into `container`, resolve every provider, build controllers and module classes,
 * and run onModuleInit. `Bunavel.create()` uses a fresh container; `@bunavel/testing` passes
 * one with overrides set.
 * @internal
 */
export async function bootstrap(
  root: ModuleImport,
  container: Container,
  afterScan?: () => void,
): Promise<ModuleRef> {
  requireBun();
  const shutdown = new AbortController();

  await container.scan({
    module: BunavelCoreModule,
    global: true,
    providers: [
      WsServer,
      ErrorMappers,
      GlobalEnhancers,
      { provide: SHUTDOWN_SIGNAL, useValue: shutdown.signal },
      { provide: SHUTDOWN_CONTROLLER, useValue: shutdown },
    ],
    exports: [WsServer, ErrorMappers, GlobalEnhancers, SHUTDOWN_SIGNAL, SHUTDOWN_CONTROLLER],
  });
  const rootRef = await container.scan(root);

  // Before anything is built (the testing module checks its overrides here).
  afterScan?.();
  await container.init();

  // Controllers are instantiated eagerly so their onModuleInit runs with providers'
  // (request-scoped ones are built per request instead).
  for (const m of container.modules) for (const c of m.controllers) m.bindingOnce(c);

  // Every module class is instantiated and gets lifecycle hooks, in dependency order (imports
  // initialize first and are destroyed last).
  for (const m of container.modules) singleton(m, m.type, 'Module');

  await container.runHook('onModuleInit');
  // From here, a transient fetched outside a request (app.get) belongs to the caller.
  container.trackTransients = false;

  return rootRef;
}
