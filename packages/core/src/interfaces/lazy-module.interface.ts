import type { Class } from '../core.types';
import type { ModuleRef } from '../di/module-ref';
import type { HookRunOptions } from './hook-run-options.interface';
import type { DynamicModule, ModuleImport } from './module-options.interface';

/**
 * What `LazyModuleLoader.load()` takes: a function that imports the module (the usual form,
 * so its file is only read when first loaded), or the module itself.
 */
export type LazyModuleSource = ModuleImport | (() => ModuleImport | Promise<ModuleImport>);

/** @internal The container as the lazy loader uses it. */
export interface LazyModuleHost {
  /** Set by the loader: claims instances first tracked in a load's async context. */
  loadSink:
    | (() => ((instance: unknown, host: ModuleRef, transient: boolean) => void) | undefined)
    | undefined;
  /** A warning, to the app's logger. */
  warn(message: string): void;
  /** Modules in dependency order. */
  readonly modules: readonly ModuleRef[];
  /** Scan `entry`, adding the modules read for the first time to `created`. */
  scanLazy(entry: ModuleImport, created: ModuleRef[]): Promise<ModuleRef>;
  /** Resolve the providers of `modules`. */
  initModules(modules: readonly ModuleRef[]): Promise<void>;
  runHook(hook: string, arg?: unknown, options?: HookRunOptions): Promise<void>;
  hookStarted(hook: string): boolean;
  moduleFor(entry: Class | DynamicModule): ModuleRef | undefined;
  /** Drop modules and instances a failed load built. */
  forget(modules: ReadonlySet<ModuleRef>, instances: ReadonlySet<unknown>): void;
}

/** @internal One load: queued, then running, then settled. */
export interface LoadJob {
  readonly entry: Class | DynamicModule;
  readonly name: string;
  readonly promise: Promise<ModuleRef>;
  state: 'queued' | 'running' | 'done' | 'failed';
  /** The queue it waits in while queued. */
  queue: LoadQueue | undefined;
  /** Loads its hooks start, run one at a time. */
  readonly children: LoadQueue;
  /** Loads its async context waits for (a hook that awaits a load): see the loader. */
  readonly awaiting: Set<LoadJob>;
  /** Modules its scan read for the first time. */
  readonly created: ModuleRef[];
  /** Instances first tracked in its async context, in order: what it owns. */
  readonly tracked: unknown[];
  /** Its ModuleRef, once done. */
  ref: ModuleRef | undefined;
  /** The warning timer while it waits in a queue behind a running load. */
  stall: ReturnType<typeof setTimeout> | undefined;
  /** Ended: an async context it left behind (a timer) no longer counts as inside it. */
  finished: boolean;
}

/** @internal Loads waiting to run one at a time. */
export interface LoadQueue {
  readonly pending: LoadJob[];
  /** The one running now. */
  current: LoadJob | undefined;
}
