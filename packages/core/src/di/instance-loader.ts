import { Scope } from '../core.constants';
import { RequestScopeRequiredError } from '../errors/request-scope-required.error';
import type { Token } from '../core.types';
import { tokenName } from '../utils/token-name';
import { bubble, circular, PendingFactoryError, resolving, runInContext } from './injector';
import type { ModuleRef, ProviderRecord } from './module-ref';

/** The container as the loader uses it. */
type LoaderHost = Pick<ModuleRef['container'], 'modules' | 'mock' | 'resolve'> & {
  track(instance: unknown, host?: ModuleRef): void;
};

/** Boot: resolves every provider, awaiting async factories along the way. */
export class InstanceLoader {
  constructor(private readonly container: LoaderHost) {}

  /**
   * Resolve every provider. Async factories are awaited first (they declare
   * their deps explicitly), so class providers can then `inject()` their
   * results synchronously. `modules`: the ones to resolve (a lazily loaded group), by default
   * every module.
   */
  async load(modules: readonly ModuleRef[] = this.container.modules): Promise<void> {
    // Missing factory dependencies fail boot, even for factories only built per request.
    for (const m of modules) {
      for (const r of m.records.values()) {
        const p = r.provider;

        if (typeof p !== 'object' || !('useFactory' in p)) continue;

        for (const dep of p.inject ?? []) {
          if (!(r.host.find(dep) ?? this.container.mock(dep, r.host))) {
            throw new Error(
              `Cannot resolve ${tokenName(dep)} (dependency of factory ${tokenName(r.token)}) in module ${r.host.name}`,
            );
          }
        }
      }
    }

    // Factories whose deps aren't classes go first: a class constructor may inject
    // any factory, so having them ready avoids constructing a class twice (once
    // to discover the missing factory, once for real). The retry in resolveAsync
    // remains as a fallback for factory → class → factory chains.
    const factories = modules.flatMap((m) =>
      [...m.records.values()].filter(
        (r) => typeof r.provider === 'object' && 'useFactory' in r.provider,
      ),
    );

    const needsClass = (r: ProviderRecord) => {
      const p = r.provider as { inject?: Token[] };

      return (p.inject ?? []).some((dep) => {
        const d = r.host.find(dep);

        return d !== undefined && (typeof d.provider === 'function' || 'useClass' in d.provider);
      });
    };

    for (const r of factories) if (!needsClass(r)) await this.resolveAtBoot(r);

    for (const r of factories) await this.resolveAtBoot(r);

    for (const m of modules) {
      for (const r of m.records.values()) await this.resolveAtBoot(r);
    }
  }

  /** A provider that turns out to be request-scoped is left for requests to build. */
  private async resolveAtBoot(r: ProviderRecord): Promise<void> {
    if (r.requestBound || r.scope === Scope.TRANSIENT) return;

    try {
      await this.resolveAsync(r);
    } catch (error) {
      if (!(error instanceof RequestScopeRequiredError)) throw error;
    }
  }

  /**
   * Resolves a record, awaiting any factory a class turns out to need along
   * the way. This makes boot independent of module import order.
   */
  private async resolveAsync(r: ProviderRecord): Promise<unknown> {
    for (let attempts = 0; ; attempts++) {
      try {
        return await this.resolveAsyncOnce(r);
      } catch (error) {
        if (error instanceof PendingFactoryError && error.record !== r && attempts < 1000) {
          await this.resolveAsync(error.record);
          continue;
        }

        throw error;
      }
    }
  }

  private async resolveAsyncOnce(r: ProviderRecord): Promise<unknown> {
    if (r.state === 'done') return r.instance;

    // Built per request / per injection, synchronously.
    if (r.requestBound || r.scope === Scope.TRANSIENT) return this.container.resolve(r);

    const p = r.provider;

    if (typeof p === 'object' && 'useFactory' in p) {
      if (r.state === 'resolving') throw circular(r.token);

      r.state = 'resolving';
      resolving.push(r.token);

      try {
        const deps: unknown[] = [];

        for (const dep of p.inject ?? []) {
          const depRecord = r.host.find(dep) ?? this.container.mock(dep, r.host);

          if (!depRecord)
            throw new Error(
              `Cannot resolve ${tokenName(dep)} (dependency of factory ${tokenName(r.token)}) in module ${r.host.name}`,
            );

          deps.push(await this.resolveAsync(depRecord));
        }

        const factory = p.useFactory as (...args: unknown[]) => unknown;

        // In the host module's context, as the synchronous path builds it: inject() and
        // anything reading the current module work in the factory's synchronous part.
        r.instance = await runInContext(r.host, () => factory(...deps));
        r.state = 'done';
        this.container.track(r.instance, r.host);

        return r.instance;
      } catch (error) {
        r.state = 'pending';
        throw error instanceof RequestScopeRequiredError ? bubble(r, error) : error;
      } finally {
        resolving.pop();
      }
    }

    return this.container.resolve(r);
  }
}
