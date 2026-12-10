import type { Scope } from '../core.constants';
import type { Token } from '../core.types';
import type { RequestScope } from '../di/request-scope';
import type { Instrumentation } from '../observe/instrumentation';
import type { HookRunOptions } from './hook-run-options.interface';
import type { Provider } from './provider.interface';

/**
 * The container as a module sees it (`moduleRef.container`): the six lookups ModuleRef
 * makes, the module list and instances that explorers walk, and the two hooks plugins use
 * for instances they create themselves (track, runHook). Generic over the module
 * and provider record types, so it needn't import module-ref.ts (which imports it);
 * ModuleRef fills them in.
 */
export interface ModuleContainer<TModule, TRecord> {
  /** Modules in dependency order (imports before importers). */
  readonly modules: TModule[];
  /** Every distinct instance, in the order it finished constructing. */
  readonly instantiated: unknown[];
  /** The app's observability hooks (loggers, tracers, metrics). */
  readonly instrumentation: Instrumentation;
  /** A record for a token no module provides, from the testing mocker (if any). */
  mock(token: Token, from: TModule): TRecord | undefined;
  resolve(record: TRecord): unknown;
  /** Resolve a record as part of `scope` (one request). */
  resolveIn(scope: RequestScope, record: TRecord): unknown;
  /** The built-in REQUEST provider's record. */
  requestRecord(host: TModule): TRecord;
  /** `token` exported by a global module other than `from`. */
  findGlobal(token: Token, from: TModule): TRecord | undefined;
  /** The provider and scope to register for `token`, after testing overrides. */
  registration(token: Token, original: Provider): { provider: Provider; scope: Scope };
  /** Track an instance created outside DI, so it gets lifecycle hooks. */
  track(instance: unknown, host?: TModule): void;
  /** Run a lifecycle hook on every tracked instance. */
  runHook(hook: string, arg?: unknown, options?: HookRunOptions): Promise<void>;
}
