import type { ModuleRef } from '@bunavel/core/internal';
import { BunavelCoreModule } from '../../bunavel-core.module';

/**
 * What modules() hides unless asked for `{ internal: true }`: the module the framework adds to
 * every app (BunavelCoreModule: WsServer, the shutdown tokens) and providers registered under a
 * plain symbol or string, which only framework code looks up.
 */
export function isInternalToken(token: unknown, host: ModuleRef): boolean {
  return host.type === BunavelCoreModule || typeof token === 'symbol' || typeof token === 'string';
}
