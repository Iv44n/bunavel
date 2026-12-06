import { Scope } from '../core.constants';
import type { Class, Token } from '../core.types';
import type { DynamicModule, ModuleImport } from '../interfaces/module-options.interface';
import type { Provider } from '../interfaces/provider.interface';
import { declaredScope } from '../utils/declared-scope';
import { ContainerLifecycle } from './lifecycle';

/** Testing overrides (ContainerOverrides) applied while scanning and registering providers. */
export abstract class ContainerOverridesLayer extends ContainerLifecycle {
  /**
   * The provider and scope to register for `token`, after overrides: an override keeps the
   * original's scope unless it declares its own; a useValue override is one value, so it is
   * a singleton.
   * @internal
   */
  registration(token: Token, original: Provider): { provider: Provider; scope: Scope } {
    const override = this.overrides?.providers.get(token);
    if (override) this.usedOverrides.add(token);
    const scope =
      (override && declaredScope(override)) ??
      (override && 'useValue' in override ? undefined : declaredScope(original)) ??
      Scope.DEFAULT;
    return { provider: override ?? original, scope };
  }

  /** The module to scan in place of `entry` (overrides.modules), itself if not replaced. */
  protected async substitute(entry: ModuleImport): Promise<Class | DynamicModule> {
    const modules = this.overrides?.modules;
    if (!modules?.size) return entry;
    const original = await entry;
    const key = modules.has(entry) ? entry : modules.has(original) ? original : undefined;
    if (key === undefined) return original;
    this.usedOverrides.add(key);
    return await modules.get(key)!;
  }
}
