import type { Class, Token } from '../core.types';
import type { ContainerOverrides } from '../interfaces/container-overrides.interface';
import type { DynamicModule } from '../interfaces/module-options.interface';
import type { ModuleRef, ProviderRecord } from './module-ref';

/** The container's state, shared by every layer of `Container` (see container.ts). */
export abstract class ContainerState {
  /** Modules in dependency order (imports before importers). */
  readonly modules: ModuleRef[] = [];
  protected readonly byKey = new Map<Class | DynamicModule, ModuleRef>();
  protected readonly globals: ModuleRef[] = [];
  /** @internal Set before scan(); see ContainerOverrides. */
  overrides: ContainerOverrides | undefined;
  /** @internal Values from the mocker, one per token, shared by every module. */
  readonly mocks = new Map<Token, ProviderRecord>();
  /** @internal Override keys (tokens, module keys) that matched something. */
  readonly usedOverrides = new Set<unknown>();
  private readonly seen = new Set<unknown>();
  /**
   * Every distinct instance, in the order it finished constructing. A
   * dependency always finishes before its dependents, so this is a valid
   * init order and its reverse is a valid shutdown order. Aliases
   * (useExisting) don't appear twice.
   */
  readonly instantiated: unknown[] = [];
  /**
   * Transients built while this is true (boot and route compilation) live as long as the
   * app and get lifecycle hooks. Ones built later outside a request (app.get(Transient))
   * are the caller's: not tracked, so they don't pile up or get onModuleDestroy.
   */
  trackTransients = true;

  /** @internal */
  track(instance: unknown): void {
    if ((typeof instance === 'object' && instance !== null) || typeof instance === 'function') {
      if (this.seen.has(instance)) return;
      this.seen.add(instance);
      this.instantiated.push(instance);
    }
  }

  protected readonly hooksRun = new Map<string, Set<unknown>>();

  protected request: ProviderRecord | undefined;
}
