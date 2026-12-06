import {
  getInjectableScope,
  getModuleOptions,
  isDynamicModule,
  type DynamicModule,
  type ModuleImport,
} from './module';
import {
  REQUEST,
  RequestScope,
  RequestScopeRequiredError,
  Scope,
  type OnRequestDestroy,
} from './scope';
import { InjectionToken, tokenName, type Class, type Provider, type Token } from './tokens';

type ProviderRecord = {
  token: Token;
  provider: Provider;
  host: ModuleRef;
  state: 'pending' | 'resolving' | 'done';
  instance?: unknown;
  /** As declared (provider object, else `@Injectable({ scope })`, else DEFAULT). */
  scope: Scope;
  /**
   * Only exists inside a request: declared Scope.REQUEST, or found at boot to depend on
   * something request-scoped (Nest's scope bubbling). Then `chain` says through what.
   */
  requestBound: boolean;
  chain?: string[];
};

/**
 * A static instance, or (for request-scoped classes) a way to get the instance of a
 * given request. The HTTP layer compiles the first kind straight into routes.
 */
export type Binding<T> =
  | { scoped: false; instance: T }
  | { scoped: true; get(scope: RequestScope): T };

// The module whose provider is currently being constructed. `inject()` reads it,
// which is how constructor/field-initializer injection works without
// reflect-metadata or parameter decorators.
let current: ModuleRef | null = null;
// The request whose instances are being built (null at boot and for singletons).
// Constructors are synchronous, so a plain variable is enough: no AsyncLocalStorage.
let currentScope: RequestScope | null = null;
const resolving: Token[] = [];
// Request-scoped and transient records under construction (circular dependency check).
const constructing = new Set<ProviderRecord>();

/** Thrown when a class injects a factory provider that hasn't been awaited yet. */
class PendingFactoryError extends Error {
  constructor(readonly record: ProviderRecord) {
    super(
      `${tokenName(record.token)} is a factory provider that has not been resolved yet. ` +
        'It was injected outside module initialization (e.g. from a constructor running after boot).',
    );
  }
}

export interface InjectOptions {
  optional?: boolean;
}

/**
 * Resolve a dependency from the module being constructed. Call it in field
 * initializers or at the top of a constructor, before any side effects
 * (subscriptions, timers): if the token is an async factory that isn't ready
 * yet, construction is retried once it is, and anything done before the
 * inject() call would happen twice.
 */
export function inject<T>(token: Token<T>): T;
export function inject<T>(token: Token<T>, options: { optional: true }): T | undefined;
export function inject<T>(token: Token<T>, options?: InjectOptions): T | undefined {
  if (!current) {
    throw new Error(
      `inject(${tokenName(token)}) was called outside an injection context. ` +
        'Call it in a constructor or field initializer of a provider or controller.',
    );
  }
  // Like Nest, the current module itself is injectable (for discovery tooling).
  if (token === ModuleRef) return current as T;
  return current.get(token, options);
}

/**
 * @internal The module whose provider is being constructed right now, or null outside an
 * injection context. Lets decorators bind an instance to its app without throwing.
 */
export function currentModuleRef(): ModuleRef | null {
  return current;
}

export class ModuleRef {
  readonly records = new Map<Token, ProviderRecord>();
  readonly imports: ModuleRef[] = [];
  readonly exportedTokens = new Set<Token>();
  readonly exportedModules: ModuleRef[] = [];
  readonly controllers: Class[] = [];
  private readonly adHoc = new Map<Class, ProviderRecord>();

  constructor(
    readonly type: Class,
    readonly container: Container,
    readonly global: boolean,
  ) {}

  get name(): string {
    return this.type.name;
  }

  get<T>(token: Token<T>, options?: InjectOptions): T | undefined {
    // Optional dependencies are never auto-mocked: their absence is meaningful.
    const record =
      this.find(token) ?? (options?.optional ? undefined : this.container.mock(token, this));
    if (!record) {
      if (options?.optional) return undefined;
      throw new Error(
        `Cannot resolve ${tokenName(token)} in module ${this.name}. ` +
          'Is it listed in providers, or exported by an imported module?',
      );
    }
    return this.container.resolve(record) as T;
  }

  /** Lookup order: own providers → exports of imported modules → global modules. */
  find(token: Token): ProviderRecord | undefined {
    if (token === REQUEST) return this.container.requestRecord(this);
    return (
      this.records.get(token) ??
      this.findInImports(token, new Set()) ??
      this.container.findGlobal(token, this)
    );
  }

  findExported(token: Token, seen: Set<ModuleRef>): ProviderRecord | undefined {
    if (seen.has(this)) return undefined;
    seen.add(this);
    if (this.exportedTokens.has(token)) {
      return this.records.get(token) ?? this.findInImports(token, seen);
    }
    for (const m of this.exportedModules) {
      const r = m.findExported(token, seen);
      if (r) return r;
    }
    return undefined;
  }

  private findInImports(token: Token, seen: Set<ModuleRef>): ProviderRecord | undefined {
    for (const m of this.imports) {
      const r = m.findExported(token, seen);
      if (r) return r;
    }
    return undefined;
  }

  /**
   * Instantiate a class in this module's injection context without registering
   * it as a provider (controllers, guards, interceptors). Cached per module
   * (unless it is transient). Throws for request-scoped classes: use binding().
   */
  instantiate<T>(cls: Class<T>): T {
    return this.container.resolve(this.find(cls) ?? this.adHocRecord(cls)) as T;
  }

  /**
   * Like instantiate() (or get() for a registered token), but a request-scoped result
   * comes back as a per-request getter instead of an error.
   */
  binding<T>(token: Token<T>): Binding<T> {
    const record = this.find(token) ?? this.adHocRecord(token);
    try {
      return { scoped: false, instance: this.container.resolve(record) as T };
    } catch (error) {
      if (!(error instanceof RequestScopeRequiredError) || !record.requestBound) throw error;
    }
    const container = this.container;
    if (record.scope !== Scope.TRANSIENT) {
      return { scoped: true, get: (scope) => container.resolveIn(scope, record) as T };
    }
    // A transient that bubbled to request scope: one instance per request for this
    // binding (a controller, a gateway connection), not one per call.
    const key = {};
    return {
      scoped: true,
      get(scope) {
        let instance = scope.instances.get(key);
        if (instance === undefined) {
          instance = container.resolveIn(scope, record);
          scope.instances.set(key, instance);
        }
        return instance as T;
      },
    };
  }

  private readonly memo = new Map<Token, Binding<unknown>>();

  /** binding(), computed once per token (controllers: built at boot, reused by routes). */
  bindingOnce<T>(token: Token<T>): Binding<T> {
    let b = this.memo.get(token);
    if (!b) this.memo.set(token, (b = this.binding(token)));
    return b as Binding<T>;
  }

  /**
   * Resolve a token inside a request scope, like Nest's `moduleRef.resolve()`: pass the
   * same scope to share instances, or a new one for fresh instances. Singletons come back
   * as is. An ended scope is refused.
   */
  resolve<T>(token: Token<T>, scope: RequestScope): T {
    if (!(scope instanceof RequestScope)) {
      throw new Error(
        `resolve(${tokenName(token)}) needs a RequestScope: new RequestScope(request)`,
      );
    }
    const record = this.find(token) ?? this.container.mock(token, this) ?? this.adHocRecord(token);
    return this.container.resolveIn(scope, record) as T;
  }

  /**
   * Providers that discovery (instances()) can't see because they aren't singletons:
   * request-scoped (declared or bubbled) or transient. Explorers that look for decorated
   * classes (@Cron, @Policy...) check these and fail boot instead of skipping them.
   */
  nonSingletons(): Array<{ cls: Function; reason: string }> {
    const out: Array<{ cls: Function; reason: string }> = [];
    for (const r of [...this.records.values(), ...this.adHoc.values()]) {
      if (!r.requestBound && r.scope !== Scope.TRANSIENT) continue;
      const p = r.provider;
      const cls = typeof p === 'function' ? p : 'useClass' in p ? p.useClass : undefined;
      if (!cls) continue;
      const reason = !r.requestBound
        ? 'transient'
        : r.chain
          ? `request-scoped (it injects ${r.chain.join(' → ')})`
          : 'request-scoped';
      out.push({ cls, reason });
    }
    return out;
  }

  private adHocRecord(token: Token): ProviderRecord {
    if (typeof token !== 'function') {
      throw new Error(
        `Cannot resolve ${tokenName(token)} in module ${this.name}. ` +
          'Is it listed in providers, or exported by an imported module?',
      );
    }
    const cls = token as Class;
    let record = this.adHoc.get(cls);
    if (!record) {
      const { provider, scope } = this.container.registration(cls, cls);
      if (
        typeof provider === 'object' &&
        'useFactory' in provider &&
        scope !== Scope.REQUEST &&
        scope !== Scope.TRANSIENT
      ) {
        // Singleton factories are awaited during init(); this record is created later.
        throw new Error(
          `overrideProvider(${cls.name}).useFactory(): ${cls.name} is not a provider of any module ` +
            '(it is instantiated on its own, e.g. as a guard), so a factory cannot replace it. Use useValue() or useClass()',
        );
      }
      record = createRecord(cls, provider, this, scope);
      this.adHoc.set(cls, record);
    }
    return record;
  }

  instances(): unknown[] {
    const out: unknown[] = [];
    for (const r of this.records.values()) if (r.state === 'done') out.push(r.instance);
    for (const r of this.adHoc.values()) if (r.state === 'done') out.push(r.instance);
    return out;
  }
}

function createRecord(
  token: Token,
  provider: Provider,
  host: ModuleRef,
  scope: Scope,
): ProviderRecord {
  return { token, provider, host, state: 'pending', scope, requestBound: scope === Scope.REQUEST };
}

function declaredScope(p: Provider): Scope | undefined {
  if (typeof p === 'function') return getInjectableScope(p);
  if ('useClass' in p) return p.scope ?? getInjectableScope(p.useClass);
  if ('useFactory' in p) return p.scope;
  return undefined;
}

function runInContext<T>(ref: ModuleRef, fn: () => T): T {
  const prev = current;
  current = ref;
  try {
    return fn();
  } finally {
    current = prev;
  }
}

function providerToken(p: Provider): Token {
  return typeof p === 'function' ? p : p.provide;
}

/**
 * Replacements applied while scanning, set by `@bunavel/testing` before `scan()`.
 * @internal
 */
export interface ContainerOverrides {
  /** By token: replaces the provider wherever it is registered or instantiated on its own. */
  providers: Map<Token, Provider>;
  /** By module class, dynamic module object or the promise an import list holds. */
  modules: Map<unknown, ModuleImport>;
  /** Supplies a value for a dependency no module provides (undefined: not mocked). */
  mocker?: (token: Token) => unknown;
}

export class Container {
  /** Modules in dependency order (imports before importers). */
  readonly modules: ModuleRef[] = [];
  private readonly byKey = new Map<Class | DynamicModule, ModuleRef>();
  private readonly globals: ModuleRef[] = [];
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

  private readonly hooksRun = new Map<string, Set<unknown>>();

  /**
   * Call `hook` on every instance that has it, in construction order (or
   * reverse), at most once per instance, so instances created later (e.g.
   * guards built during route compilation) can be caught up by a second call.
   * With `isolate`, a throwing hook is logged and the rest still run.
   */
  async runHook(
    hook: string,
    arg?: unknown,
    options: { reverse?: boolean; isolate?: boolean; concurrent?: boolean } = {},
  ): Promise<void> {
    let done = this.hooksRun.get(hook);
    if (!done) this.hooksRun.set(hook, (done = new Set()));
    const list = options.reverse ? [...this.instantiated].reverse() : [...this.instantiated];
    const run = async (instance: unknown): Promise<void> => {
      if (done.has(instance)) return;
      const fn = (instance as Record<string, unknown>)[hook];
      if (typeof fn !== 'function') return;
      try {
        await fn.call(instance, arg);
      } catch (error) {
        // Not marked done, so a retried init() runs this hook again.
        if (!options.isolate) throw error;
        console.error(
          `[bunavel] ${hook} failed in ${(instance as object).constructor?.name ?? 'provider'}:`,
          error,
        );
      }
      done.add(instance);
    };
    // Concurrent: every hook starts at once, so none waits on another's order.
    if (options.concurrent) await Promise.all(list.map(run));
    else for (const instance of list) await run(instance);
  }

  private request: ProviderRecord | undefined;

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

  /**
   * A record for a token no module provides, from the testing mocker (if any). Not tracked:
   * a mock gets no lifecycle hooks.
   * @internal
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

  /** The module to scan in place of `entry` (overrides.modules), itself if not replaced. */
  private async substitute(entry: ModuleImport): Promise<Class | DynamicModule> {
    const modules = this.overrides?.modules;
    if (!modules?.size) return entry;
    const original = await entry;
    const key = modules.has(entry) ? entry : modules.has(original) ? original : undefined;
    if (key === undefined) return original;
    this.usedOverrides.add(key);
    return await modules.get(key)!;
  }

  async scan(root: ModuleImport): Promise<ModuleRef> {
    return this.scanModule(await this.substitute(root), []);
  }

  private async scanModule(entry: Class | DynamicModule, path: string[]): Promise<ModuleRef> {
    const existing = this.byKey.get(entry);
    if (existing) return existing;

    const type = isDynamicModule(entry) ? entry.module : entry;
    const staticOpts = getModuleOptions(type);
    if (!staticOpts && !isDynamicModule(entry)) {
      throw new Error(
        `${type.name} is not a module. Did you forget @Module()? (path: ${[...path, type.name].join(' → ')})`,
      );
    }
    const dyn = isDynamicModule(entry) ? entry : undefined;
    const opts = {
      imports: [...(staticOpts?.imports ?? []), ...(dyn?.imports ?? [])],
      providers: [...(staticOpts?.providers ?? []), ...(dyn?.providers ?? [])],
      controllers: [...(staticOpts?.controllers ?? []), ...(dyn?.controllers ?? [])],
      exports: [...(staticOpts?.exports ?? []), ...(dyn?.exports ?? [])],
      global: dyn?.global ?? staticOpts?.global ?? false,
    };

    const ref = new ModuleRef(type, this, opts.global);
    this.byKey.set(entry, ref);
    if (ref.global) this.globals.push(ref);

    // Imports an override swapped, with the type they replaced: `exports: [Original]` then
    // re-exports the replacement. Per module, since overrides match one dynamic module object.
    const swappedFrom = new Map<ModuleRef, Class>();
    for (const imp of opts.imports) {
      const original = await imp;
      const resolved = await this.substitute(imp);
      const imported = await this.scanModule(resolved, [...path, type.name]);
      ref.imports.push(imported);
      if (resolved !== original) {
        swappedFrom.set(imported, isDynamicModule(original) ? original.module : original);
      }
    }

    for (const p of opts.providers) {
      const token = providerToken(p);
      const { provider, scope } = this.registration(token, p);
      ref.records.set(token, createRecord(token, provider, ref, scope));
    }
    ref.controllers.push(...opts.controllers);

    for (const e of opts.exports) {
      const exported = await e;
      // A replaced dynamic module (overrides.modules, keyed by the object or the promise the
      // list holds) is exported as its replacement.
      const replacement = isDynamicModule(exported)
        ? (this.overrides?.modules.get(e) ?? this.overrides?.modules.get(exported))
        : undefined;
      const value = replacement === undefined ? exported : await replacement;
      if (
        isDynamicModule(value) ||
        (typeof value === 'function' && getModuleOptions(value as Class))
      ) {
        const key = value as Class | DynamicModule;
        // A class export also matches an imported dynamic module of that class (exports: [ConfigModule]
        // after imports: [ConfigModule.forRoot()]).
        // Prefer this module's own imports, so a static registration of the same class
        // elsewhere can't shadow the dynamic instance this module actually imported.
        // `exports: [Original]` also matches an import an override swapped for another module.
        const matches = ref.imports.filter((i) =>
          isDynamicModule(value)
            ? i === this.byKey.get(key)
            : i.type === value || swappedFrom.get(i) === value,
        );
        const fallback = this.byKey.get(key);
        if (matches.length === 0 && fallback) matches.push(fallback);
        if (matches.length === 0)
          throw new Error(
            `${ref.name} exports module ${tokenNameOf(value)} which it does not import`,
          );
        ref.exportedModules.push(...matches);
      } else {
        ref.exportedTokens.add(value as Token);
      }
    }

    this.modules.push(ref);
    return ref;
  }

  findGlobal(token: Token, from: ModuleRef): ProviderRecord | undefined {
    for (const g of this.globals) {
      if (g === from) continue;
      const r = g.findExported(token, new Set());
      if (r) return r;
    }
    return undefined;
  }

  /**
   * Resolve every provider. Async factories are awaited first (they declare
   * their deps explicitly), so class providers can then `inject()` their
   * results synchronously.
   */
  async init(): Promise<void> {
    // Missing factory dependencies fail boot, even for factories only built per request.
    for (const m of this.modules) {
      for (const r of m.records.values()) {
        const p = r.provider;
        if (typeof p !== 'object' || !('useFactory' in p)) continue;
        for (const dep of p.inject ?? []) {
          if (!(r.host.find(dep) ?? this.mock(dep, r.host))) {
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
    const factories = this.modules.flatMap((m) =>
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
    for (const m of this.modules) {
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
    if (r.requestBound || r.scope === Scope.TRANSIENT) return this.resolve(r);
    const p = r.provider;
    if (typeof p === 'object' && 'useFactory' in p) {
      if (r.state === 'resolving') throw this.circular(r.token);
      r.state = 'resolving';
      resolving.push(r.token);
      try {
        const deps: unknown[] = [];
        for (const dep of p.inject ?? []) {
          const depRecord = r.host.find(dep) ?? this.mock(dep, r.host);
          if (!depRecord)
            throw new Error(
              `Cannot resolve ${tokenName(dep)} (dependency of factory ${tokenName(r.token)}) in module ${r.host.name}`,
            );
          deps.push(await this.resolveAsync(depRecord));
        }
        const factory = p.useFactory as (...args: unknown[]) => unknown;
        r.instance = await factory(...deps);
        r.state = 'done';
        this.track(r.instance);
        return r.instance;
      } catch (error) {
        r.state = 'pending';
        throw error instanceof RequestScopeRequiredError ? this.bubble(r, error) : error;
      } finally {
        resolving.pop();
      }
    }
    return this.resolve(r);
  }

  resolve(r: ProviderRecord): unknown {
    if (r.state === 'done') return r.instance;
    if (r.requestBound) return this.resolveScoped(r);
    if (r.scope === Scope.TRANSIENT) return this.construct(r, currentScope);
    if (r.state === 'resolving') throw this.circular(r.token);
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
      this.track(r.instance);
      return r.instance;
    } catch (err) {
      r.state = 'pending';
      if (!(err instanceof RequestScopeRequiredError)) throw err;
      bound = this.bubble(r, err);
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

  /** Scope bubbling: r depends on something request-scoped, so it is request-scoped too. */
  private bubble(r: ProviderRecord, error: RequestScopeRequiredError): RequestScopeRequiredError {
    r.requestBound = true;
    r.chain = error.chain;
    return new RequestScopeRequiredError([tokenName(r.token), ...error.chain]);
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
    if (constructing.has(r)) throw this.circular(r.token);
    constructing.add(r);
    resolving.push(r.token);
    try {
      const instance = this.create(r);
      if (!scope) {
        if (this.trackTransients) this.track(instance);
      } else if (ownsInstance(r.provider) && hasDestroyHook(instance)) {
        (scope.destroyable ??= []).push(instance);
      }
      return instance;
    } catch (error) {
      // A transient built at boot that needs a request: it (and its consumer) bubble up.
      if (!scope && error instanceof RequestScopeRequiredError) throw this.bubble(r, error);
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

  private circular(token: Token): Error {
    const chain = [...resolving, token].map(tokenName).join(' → ');
    return new Error(`Circular dependency detected: ${chain}`);
  }
}

/** Aliases and values are owned (and cleaned up) by whoever made them, not this record. */
function ownsInstance(p: Provider): boolean {
  return typeof p === 'function' || !('useExisting' in p || 'useValue' in p);
}

function hasDestroyHook(instance: unknown): instance is OnRequestDestroy {
  return (
    typeof instance === 'object' &&
    instance !== null &&
    typeof (instance as { onRequestDestroy?: unknown }).onRequestDestroy === 'function'
  );
}

function tokenNameOf(v: unknown): string {
  if (typeof v === 'function') return v.name;
  if (isDynamicModule(v)) return v.module.name;
  if (v instanceof InjectionToken) return v.toString();
  return String(v);
}
