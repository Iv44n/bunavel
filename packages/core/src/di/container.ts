import { REQUEST, Scope } from '../core.constants';
import type { Class, Token } from '../core.types';
import { RequestScopeRequiredError } from '../errors/request-scope-required.error';
import type { ContainerOverrides } from '../interfaces/container-overrides.interface';
import type { HookRunOptions } from '../interfaces/hook-run-options.interface';
import type { LazyModuleHost } from '../interfaces/lazy-module.interface';
import type { DynamicModule, ModuleImport } from '../interfaces/module-options.interface';
import type { ModuleContainer } from '../interfaces/module-container.interface';
import type { Provider } from '../interfaces/provider.interface';
import { hasDestroyHook } from '../utils/has-destroy-hook';
import { ownsInstance } from '../utils/owns-instance';
import { tokenName } from '../utils/token-name';
import { DependenciesScanner } from './dependencies-scanner';
import { bubble, circular, PendingFactoryError, resolving, runInContext } from './injector';
import { InstanceLoader } from './instance-loader';
import { buildBuiltin, isBuiltin } from './builtins';
import { Instrumentation } from '../observe/instrumentation';
import { LifecycleHooks } from './lifecycle';
import { createRecord, type ModuleRef, type ProviderRecord } from './module-ref';
import type { RequestScope } from './request-scope';
import { TestingOverrides } from './testing-overrides';

// The request whose instances are being built (null at boot and for singletons).
// Constructors are synchronous, so a plain variable is enough: no AsyncLocalStorage.
let currentScope: RequestScope | null = null;
// Request-scoped and transient records under construction (circular dependency check).
const constructing = new Set<ProviderRecord>();

/**
 * The DI container. Building instances (resolve, resolveIn) happens here, on every request;
 * the cold work is delegated: DependenciesScanner reads modules, InstanceLoader resolves
 * every provider at boot, LifecycleHooks runs hooks, TestingOverrides applies overrides.
 */
export class Container implements ModuleContainer<ModuleRef, ProviderRecord>, LazyModuleHost {
  /** Modules in dependency order (imports before importers). */
  readonly modules: ModuleRef[] = [];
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
  /** The app's observability hooks: its loggers, tracers and metrics observe calls here. */
  readonly instrumentation = new Instrumentation();
  private readonly seen = new Set<unknown>();
  private request: ProviderRecord | undefined;
  private builtins: Map<Token, ProviderRecord> | undefined;
  private readonly testing = new TestingOverrides();
  private readonly scanner = new DependenciesScanner(this, this.testing);
  private readonly loader = new InstanceLoader(this);
  private readonly hooks = new LifecycleHooks(this.instantiated, () => this.instrumentation.logger);

  /** @internal Set before scan(); see ContainerOverrides. */
  get overrides(): ContainerOverrides | undefined {
    return this.testing.overrides;
  }
  set overrides(overrides: ContainerOverrides | undefined) {
    this.testing.overrides = overrides;
  }
  /** @internal Values from the mocker, one per token, shared by every module. */
  get mocks(): Map<Token, ProviderRecord> {
    return this.testing.mocks;
  }
  /** @internal Override keys (tokens, module keys) that matched something. */
  get usedOverrides(): Set<unknown> {
    return this.testing.usedOverrides;
  }

  /** @internal `host`: the module that built it, when the container did. */
  track(instance: unknown, host?: ModuleRef, transient = false): void {
    if ((typeof instance === 'object' && instance !== null) || typeof instance === 'function') {
      if (this.seen.has(instance)) return;

      this.seen.add(instance);
      this.instantiated.push(instance);

      // Tracked first while a lazy load runs, in its async context: the load decides.
      if (host) this.loadSink?.()?.(instance, host, transient);
    }
  }

  /** @internal A warning from the framework: to the app's logger, else the console. */
  warn(message: string): void {
    const logger = this.instrumentation.logger;

    if (logger) logger.forContext('bunavel').warn(message);
    else console.warn(`[bunavel] ${message}`);
  }

  /** Scan `root` and everything it imports into `modules`. */
  scan(root: ModuleImport): Promise<ModuleRef> {
    return this.scanner.scan(root);
  }

  /** A global module's export, else one of the built-ins every module can inject. */
  findGlobal(token: Token, from: ModuleRef): ProviderRecord | undefined {
    return this.scanner.findGlobal(token, from) ?? this.builtin(token, from);
  }

  /** DiscoveryService and LazyModuleLoader: one per app, built on first use. */
  private builtin(token: Token, host: ModuleRef): ProviderRecord | undefined {
    if (!isBuiltin(token)) return undefined;

    let record = this.builtins?.get(token);

    if (!record)
      (this.builtins ??= new Map()).set(token, (record = buildBuiltin(this, token, host)));

    return record;
  }

  /** Resolve every provider (see InstanceLoader). */
  init(): Promise<void> {
    return this.loader.load();
  }

  /** See LifecycleHooks.run(). */
  runHook(hook: string, arg?: unknown, options?: HookRunOptions): Promise<void> {
    return this.hooks.run(hook, arg, options);
  }

  /** @internal Scan a lazily loaded module (see LazyModuleLoader). */
  scanLazy(entry: ModuleImport, created: ModuleRef[]): Promise<ModuleRef> {
    return this.scanner.scan(entry, created);
  }

  /** @internal Resolve the providers of a lazily loaded group of modules. */
  initModules(modules: readonly ModuleRef[]): Promise<void> {
    return this.loader.load(modules);
  }

  /**
   * @internal The lazy load running in the current async context, as a function that claims
   * the instances tracked there first (transients built there are tracked too).
   */
  loadSink:
    | (() => ((instance: unknown, host: ModuleRef, transient: boolean) => void) | undefined)
    | undefined;

  /** @internal Whether a lifecycle hook has started running on the app. */
  hookStarted(hook: string): boolean {
    return this.hooks.started(hook);
  }

  /** @internal Drops what a failed lazy load scanned and built. */
  forget(modules: ReadonlySet<ModuleRef>, instances: ReadonlySet<unknown>): void {
    this.scanner.forget(modules);
    this.hooks.forget(instances);

    for (let i = this.instantiated.length - 1; i >= 0; i--) {
      const instance = this.instantiated[i];

      if (!instances.has(instance)) continue;

      this.instantiated.splice(i, 1);
      this.seen.delete(instance);
    }
  }

  /** The module scanned for `entry` (a module class or the DynamicModule object imported). */
  moduleFor(entry: Class | DynamicModule): ModuleRef | undefined {
    return this.scanner.moduleFor(entry);
  }

  /** @internal See TestingOverrides.registration(). */
  registration(token: Token, original: Provider): { provider: Provider; scope: Scope } {
    return this.testing.registration(token, original);
  }

  /** @internal See TestingOverrides.mock(). */
  mock(token: Token, from: ModuleRef): ProviderRecord | undefined {
    return this.testing.mock(token, from);
  }

  /**
   * REQUEST is a built-in request-scoped provider visible from every module, so it bubbles
   * like any other (classes, factory `inject: [REQUEST]`, aliases).
   * @internal
   */
  requestRecord(host: ModuleRef): ProviderRecord {
    return (this.request ??= createRecord(
      REQUEST,
      { provide: REQUEST, useFactory: () => currentScope?.request },
      host,
      Scope.REQUEST,
    ));
  }

  resolve(r: ProviderRecord): unknown {
    if (r.state === 'done') return r.instance;

    if (r.requestBound) return this.resolveScoped(r);

    if (r.scope === Scope.TRANSIENT) return this.construct(r, currentScope);

    if (r.state === 'resolving') throw circular(r.token);

    const p = r.provider;

    if (typeof p === 'object' && 'useFactory' in p) throw new PendingFactoryError(r);

    r.state = 'resolving';
    resolving.push(r.token);
    // A singleton never captures a request's instances, even if first built during one.
    const scope = currentScope;

    currentScope = null;
    let bound: RequestScopeRequiredError;

    try {
      r.instance = this.create(r);
      r.state = 'done';
      this.track(r.instance, r.host);

      return r.instance;
    } catch (err) {
      r.state = 'pending';

      if (!(err instanceof RequestScopeRequiredError)) throw err;

      bound = bubble(r, err);
    } finally {
      currentScope = scope;
      resolving.pop();
    }

    // It needs a request after all: build it in this one, if there is one.
    if (scope) return this.resolveScoped(r);

    throw bound;
  }

  /** Resolve a record as part of `scope` (one request). */
  resolveIn(scope: RequestScope, r: ProviderRecord): unknown {
    if (r.state === 'done') return r.instance;

    if (scope.ended)
      throw new Error(`Cannot resolve ${tokenName(r.token)}: its request scope has ended`);

    // Already built for this request (the common case for stand-ins called per request).
    const hit = scope.instances.get(r);

    if (hit !== undefined) return hit;

    const prev = currentScope;

    currentScope = scope;

    try {
      return this.resolve(r);
    } finally {
      currentScope = prev;
    }
  }

  private resolveScoped(r: ProviderRecord): unknown {
    const scope = currentScope;

    if (!scope) throw new RequestScopeRequiredError([tokenName(r.token), ...(r.chain ?? [])]);

    if (r.scope === Scope.TRANSIENT) return this.construct(r, scope);

    const instances = scope.instances;
    const hit = instances.get(r);

    if (hit !== undefined || instances.has(r)) return hit;

    const instance = this.construct(r, scope);

    instances.set(r, instance);

    return instance;
  }

  /** A new instance of a request-scoped or transient record, owned by `scope` if given. */
  private construct(r: ProviderRecord, scope: RequestScope | null): unknown {
    if (constructing.has(r)) throw circular(r.token);

    constructing.add(r);
    resolving.push(r.token);

    try {
      const instance = this.create(r);

      if (!scope) {
        // One built in a lazy load's async context is that load's (whoever its host or
        // consumer: it's built for the load); else, tracked while booting.
        if (this.trackTransients || this.loadSink?.()) this.track(instance, r.host, true);
      } else if (ownsInstance(r.provider) && hasDestroyHook(instance)) {
        (scope.destroyable ??= []).push(instance);
      }

      return instance;
    } catch (error) {
      // A transient built at boot that needs a request: it (and its consumer) bubble up.
      if (!scope && error instanceof RequestScopeRequiredError) throw bubble(r, error);

      throw error;
    } finally {
      constructing.delete(r);
      resolving.pop();
    }
  }

  private create(r: ProviderRecord): unknown {
    const p = r.provider;

    if (typeof p === 'function') return runInContext(r.host, () => new p());

    if ('useClass' in p) return runInContext(r.host, () => new p.useClass());

    if ('useValue' in p) return p.useValue;

    if ('useExisting' in p) return r.host.get(p.useExisting);

    // Only request-scoped and transient factories get here (singletons are awaited at boot).
    const deps = (p.inject ?? []).map((dep) => r.host.get(dep));
    const factory = p.useFactory as (...args: unknown[]) => unknown;
    // In the host module's context, so inject() inside the factory body works too.
    const out = runInContext(r.host, () => factory(...deps));

    if (out instanceof Promise) {
      throw new Error(
        `${tokenName(r.token)} is a ${r.requestBound ? 'request-scoped' : 'transient'} factory and returned a Promise. ` +
          'It runs on every request (or injection), so it must be synchronous: move the async part into a singleton factory and inject that',
      );
    }

    return out;
  }
}
