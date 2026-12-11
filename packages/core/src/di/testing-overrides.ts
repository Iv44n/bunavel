import { REQUEST, Scope } from '../core.constants';
import type { Class, Token } from '../core.types';
import type { ContainerOverrides } from '../interfaces/container-overrides.interface';
import type { DynamicModule, ModuleImport } from '../interfaces/module-options.interface';
import type { Provider } from '../interfaces/provider.interface';
import { declaredScope } from '../utils/declared-scope';
import { createRecord, ModuleRef, type ProviderRecord } from './module-ref';

/**
 * The testing module's overrides (ContainerOverrides) and the mocker's values, applied
 * while scanning modules and registering providers. Inert when no overrides are set.
 */
export class TestingOverrides {
  /** Set before scan(); see ContainerOverrides. */
  overrides: ContainerOverrides | undefined;
  /** Values from the mocker, one per token, shared by every module. */
  readonly mocks = new Map<Token, ProviderRecord>();
  /** Override keys (tokens, module keys) that matched something. */
  readonly usedOverrides = new Set<unknown>();

  /**
   * The provider and scope to register for `token`, after overrides: an override keeps the
   * original's scope unless it declares its own; a useValue override is one value, so it is
   * a singleton.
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
  async substitute(entry: ModuleImport): Promise<Class | DynamicModule> {
    const modules = this.overrides?.modules;

    if (!modules?.size) return entry;

    const original = await entry;
    const key = modules.has(entry) ? entry : modules.has(original) ? original : undefined;

    if (key === undefined) return original;

    this.usedOverrides.add(key);

    return await modules.get(key)!;
  }

  /**
   * The replacement of an exported dynamic module, keyed by the object or the promise the
   * exports list holds; undefined if it isn't replaced.
   */
  exportReplacement(entry: unknown, exported: unknown): ModuleImport | undefined {
    return this.overrides?.modules.get(entry) ?? this.overrides?.modules.get(exported);
  }

  /**
   * A record for a token no module provides, from the testing mocker (if any). Not tracked:
   * a mock gets no lifecycle hooks.
   */
  mock(token: Token, from: ModuleRef): ProviderRecord | undefined {
    const mocker = this.overrides?.mocker;

    if (!mocker || token === REQUEST || token === ModuleRef) return undefined;

    let record = this.mocks.get(token);

    if (record) return record;

    const value = mocker(token);

    if (value === undefined) return undefined;

    record = createRecord(token, { provide: token, useValue: value }, from, Scope.DEFAULT);
    record.state = 'done';
    record.instance = value;
    this.mocks.set(token, record);

    return record;
  }
}
