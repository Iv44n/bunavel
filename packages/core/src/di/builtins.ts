import { Scope } from '../core.constants';
import type { Token } from '../core.types';
import { DiscoveryService } from '../discovery/discovery.service';
import { tokenName } from '../utils/token-name';
import type { Container } from './container';
import { runInContext } from './injector';
import { LazyModuleLoader } from './lazy-module-loader';
import { createRecord, type ModuleRef, type ProviderRecord } from './module-ref';

/** Whether `token` is one of the providers every module can inject without importing it. */
export const isBuiltin = (token: Token): boolean =>
  token === DiscoveryService || token === LazyModuleLoader;

/**
 * The record of a built-in (DiscoveryService, LazyModuleLoader), built now: one per app. A
 * testing override replaces it as it would any provider. Tracked, so it gets lifecycle hooks.
 */
export function buildBuiltin(container: Container, token: Token, host: ModuleRef): ProviderRecord {
  const build = () =>
    token === DiscoveryService ? new DiscoveryService(container) : new LazyModuleLoader(container);
  const { provider } = container.registration(token, { provide: token, useFactory: build });
  const record = createRecord(token, provider, host, Scope.DEFAULT);

  if (typeof provider === 'object' && 'useFactory' in provider) {
    const factory = provider.useFactory as (...deps: unknown[]) => unknown;
    const deps = (provider.inject ?? []).map((dep) => host.get(dep));
    const value = runInContext(host, () => factory(...deps));

    if (value instanceof Promise)
      throw new Error(`${tokenName(token)}: an override's factory must be synchronous`);

    record.instance = value;
    record.state = 'done';
    container.track(value, host);
  } else container.resolve(record);

  return record;
}
