import type { ModuleRef } from '@bunavel/core';

const message =
  'A command, query or event was dispatched while providers are still being built ' +
  '(from a constructor, a field initializer or a provider factory). Handlers built later ' +
  'would be missed: dispatch from onModuleInit, onApplicationBootstrap or later';

/**
 * The buses' hook until the explorer installs its own: the explorer is a provider, so
 * until it exists the app is still building its providers, whatever the caller.
 */
export function refuseNotReady(): void {
  throw new Error(message);
}

/**
 * Throws while providers are being constructed: while any singleton isn't built yet. That
 * covers a constructor or factory (its own provider is still being built) and an async
 * factory after an `await`.
 */
export function refuseWhileBuilding(moduleRef: ModuleRef): void {
  if (stillBuilding(moduleRef)) throw new Error(message);
}

function stillBuilding(moduleRef: ModuleRef): boolean {
  for (const mod of moduleRef.container.modules) {
    for (const record of mod.records.values()) {
      // A singleton not built yet (request-scoped and transient ones are never "done").
      if (record.state !== 'done' && !record.requestBound && record.scope !== 'transient')
        return true;
    }
  }

  return false;
}
