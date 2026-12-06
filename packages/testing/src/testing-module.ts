import {
  RequestScope,
  type Class,
  type DynamicModule,
  type ModuleImport,
  type ModuleOptions,
  type Provider,
  type Token,
} from '@bunavel/core';
import { Container, isDynamicModule, tokenName, type ModuleRef } from '@bunavel/core/internal';
import {
  Application,
  type CanActivate,
  type ExceptionFilter,
  type Interceptor,
} from '@bunavel/http';
import { bootstrap } from '@bunavel/http/internal';

/** The values a factory's `inject` tokens resolve to, in order. */
export type InjectedValues<D extends readonly Token[]> = {
  [K in keyof D]: D[K] extends Token<infer U> ? U : never;
};

/** `useFactory({ factory, inject })`, as in Nest: `inject` tokens become the factory's arguments. */
export interface OverrideFactory<T, D extends readonly Token[]> {
  factory: (...deps: InjectedValues<D>) => T | Promise<T>;
  inject?: D;
}

/** What `overrideProvider(token)` returns: pick the replacement, get the builder back. */
export interface OverrideBy<T> {
  /** One value, used as is (a singleton, whatever the original's scope). */
  useValue(value: T): TestingModuleBuilder;
  /** A class built in the original's place; keeps the original's scope unless it declares one. */
  useClass(cls: Class<T>): TestingModuleBuilder;
  /** A factory (async allowed for singletons); keeps the original's scope. */
  useFactory<const D extends readonly Token[] = []>(
    options: OverrideFactory<T, D>,
  ): TestingModuleBuilder;
  /** Shorthand for a factory without dependencies. */
  useFactory(factory: () => T | Promise<T>): TestingModuleBuilder;
}

/** What `overrideGuard()`, `overrideInterceptor()` and `overrideFilter()` return. */
export interface OverrideEnhancerBy<E> {
  useValue(value: E): TestingModuleBuilder;
  useClass(cls: Class<E>): TestingModuleBuilder;
}

/** Called for every dependency no module provides; return undefined to leave it unresolved. */
export type MockFactory = (token: Token) => unknown;

/** A module to replace: by reference, so pass the same object (or class) the app imports. */
export type ModuleKey = Class | DynamicModule | Promise<DynamicModule>;

/**
 * The root of a `createTestingModule({ imports, providers, controllers })`. Not decorated: the
 * metadata is passed as a dynamic module, so each testing module has its own.
 */
class RootTestModule {}

function isMetadata(value: ModuleImport | ModuleOptions): value is ModuleOptions {
  return typeof value === 'object' && !(value instanceof Promise) && !isDynamicModule(value);
}

/** Collects overrides, then builds a {@link TestingModule} with `compile()`. */
export class TestingModuleBuilder {
  private readonly providers = new Map<Token, Provider>();
  private readonly modules = new Map<unknown, ModuleImport>();
  private mocker: MockFactory | undefined;

  constructor(private readonly root: ModuleImport) {}

  /**
   * Replace a provider wherever it is registered (any module, deep imports, global modules)
   * or instantiated on its own (guards, interceptors, filters, controllers). Applied before
   * anything is built, so `inject()` in constructors and field initializers gets the
   * replacement.
   */
  overrideProvider<T>(token: Token<T>): OverrideBy<T> {
    const set = (provider: Provider) => {
      this.providers.set(token, provider);
      return this;
    };
    return {
      useValue: (value) => set({ provide: token, useValue: value }),
      useClass: (cls) => set({ provide: token, useClass: cls }),
      useFactory: (options: OverrideFactory<T, readonly Token[]> | (() => T | Promise<T>)) =>
        typeof options === 'function'
          ? set({ provide: token, useFactory: options })
          : set({
              provide: token,
              useFactory: options.factory as (...deps: never[]) => T | Promise<T>,
              inject: [...(options.inject ?? [])],
            }),
    };
  }

  /** Replace a guard class everywhere it is used: `@UseGuards()`, `useGlobalGuards()`, providers. */
  overrideGuard(guard: Class<CanActivate>): OverrideEnhancerBy<CanActivate> {
    return this.enhancer(guard);
  }

  /** Replace an interceptor class everywhere it is used. */
  overrideInterceptor(interceptor: Class<Interceptor>): OverrideEnhancerBy<Interceptor> {
    return this.enhancer(interceptor);
  }

  /**
   * Replace an exception filter class everywhere it is used. The replacement's own
   * `@Catch()` decides what it catches (none: everything).
   */
  overrideFilter(filter: Class<ExceptionFilter>): OverrideEnhancerBy<ExceptionFilter> {
    return this.enhancer(filter);
  }

  /** Replace an imported module (matched by reference) with another, wherever it is imported. */
  overrideModule(module: ModuleKey): {
    useModule(replacement: ModuleImport): TestingModuleBuilder;
  } {
    return {
      useModule: (replacement) => {
        this.modules.set(module, replacement);
        return this;
      },
    };
  }

  /**
   * Auto-mock dependencies no module provides: `factory(token)` is called once per missing
   * token, and its value is shared by every module (`get(token)` returns it). Return undefined
   * to leave a token unresolved (the usual error). Optional injections and `REQUEST` are never
   * mocked, and mocks get no lifecycle hooks.
   */
  useMocker(factory: MockFactory): this {
    this.mocker = factory;
    return this;
  }

  /**
   * Scan, resolve every provider and run onModuleInit, like `Bunavel.create()`. Each call
   * builds a new, independent module.
   */
  async compile(): Promise<TestingModule> {
    const container = new Container();
    container.overrides = {
      providers: new Map(this.providers),
      modules: new Map(this.modules),
      mocker: this.mocker,
    };
    const root = await bootstrap(this.root, container, () => checkScanned(container));
    // A class may be used on its own later (a guard, interceptor, filter): warned about at close().
    const pending = [...this.providers.keys()].filter((t) => !container.usedOverrides.has(t));
    return new TestingModule(container, root, pending);
  }

  private enhancer<E>(cls: Class<E>): OverrideEnhancerBy<E> {
    return {
      useValue: (value) => {
        this.providers.set(cls, { provide: cls, useValue: value });
        return this;
      },
      useClass: (replacement) => {
        this.providers.set(cls, { provide: cls, useClass: replacement });
        return this;
      },
    };
  }
}

/**
 * A compiled testing module. It is the application itself: `get()`, `handle()`, `init()`,
 * `close()` and everything else `Bunavel.create()` returns, plus `resolve()` without a scope.
 */
export class TestingModule extends Application {
  private readonly scopes: RequestScope[] = [];
  private closed: Promise<void> | undefined;

  /** @internal Built by `TestingModuleBuilder.compile()`. */
  constructor(
    container: Container,
    root: ModuleRef,
    private readonly pendingOverrides: Token[] = [],
  ) {
    super(container, root);
  }

  /**
   * Resolve a request-scoped or transient provider. Without `scope`, each call uses a new
   * one (fresh instances, `REQUEST` undefined), ended by `close()` if it built anything.
   * Pass `new RequestScope(fakeRequest)` to share instances or set `REQUEST`. Singletons
   * come back as is; a token no module provides goes to the mocker, as with `get()`.
   */
  override resolve<T>(token: Token<T>, scope?: RequestScope): T {
    if (this.closed) throw new Error(`resolve(${tokenName(token)}): the testing module is closed`);
    if (scope !== undefined) return super.resolve(token, scope);
    const fresh = new RequestScope();
    try {
      return super.resolve(token, fresh);
    } finally {
      // Only scopes that own something need ending (a singleton or mock owns nothing).
      if (fresh.instances.size > 0 || fresh.destroyable) this.scopes.push(fresh);
    }
  }

  /** Nest's `moduleRef.createNestApplication()`: the testing module already is the app. */
  createNestApplication(): this {
    return this;
  }

  /**
   * Ends the scopes `resolve()` created (onRequestDestroy), then shuts down like the app:
   * SHUTDOWN_SIGNAL, beforeShutdown, onModuleDestroy, beforeApplicationShutdown,
   * onApplicationShutdown. Idempotent.
   */
  override close(signal?: string): Promise<void> {
    return (this.closed ??= this.endScopes()
      .then(() => super.close(signal))
      .then(() => this.warnUnused()));
  }

  /**
   * A class override can first be used late (a guard compiled with the routes, a class built
   * through ModuleRef.resolve() in a handler), so an unused one is only known at the end.
   */
  private warnUnused(): void {
    const unused = this.pendingOverrides.filter((t) => !this.container.usedOverrides.has(t));
    if (unused.length === 0) return;
    console.warn(
      `[bunavel] Override of ${unused.map(tokenName).join(', ')} was never used: no module provides it, ` +
        'and nothing built it (as a guard, interceptor, filter, controller or through resolve()). ' +
        'Is the class listed in providers, or did an overrideModule() remove the module that was?',
    );
  }

  /** `await using app = await Test.createTestingModule(AppModule).compile()` closes it at scope exit. */
  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  private async endScopes(): Promise<void> {
    for (const scope of this.scopes.splice(0)) await scope.end();
  }
}

/** Throws for overrideModule()/overrideProvider() targets the scan never met (tokens; classes are warned about at close()). */
function checkScanned(container: Container): void {
  const overrides = container.overrides!;
  const types = new Set(container.modules.map((m) => m.type));
  for (const key of overrides.modules.keys()) {
    if (container.usedOverrides.has(key)) continue;
    const name = moduleName(key);
    let hint =
      'Modules are matched by reference: pass the same class or dynamic module object the app imports';
    if (typeof key === 'function' && types.has(key as Class)) {
      hint = `The app imports a dynamic module of ${name} (like ${name}.forRoot()), not the class: pass that same object (export it from where it is created)`;
    } else if (isDynamicModule(key) && types.has(key.module)) {
      hint = `This ${name} object is not the one the app imports: each ${name}.forRoot() call creates a new module, so pass the object the app imports (export it from where it is created)`;
    }
    throw new Error(`overrideModule(${name}) matched no import. ${hint}`);
  }
  for (const token of overrides.providers.keys()) {
    if (typeof token === 'function' || container.usedOverrides.has(token)) continue;
    throw new Error(
      `overrideProvider(${tokenName(token)}) matched no provider: no module registers it. ` +
        'Is it in providers? (A module replaced with overrideModule() no longer registers its providers.)',
    );
  }
}

function moduleName(key: unknown): string {
  if (typeof key === 'function') return key.name;
  if (isDynamicModule(key)) return key.module.name;
  return 'a dynamic module promise';
}

/** Nest's `Test`: `Test.createTestingModule(AppModule).overrideProvider(X).useValue(fake).compile()`. */
export const Test = {
  /** Start from a module class, a dynamic module, or `{ imports, providers, controllers }`. */
  createTestingModule(root: ModuleImport | ModuleOptions): TestingModuleBuilder {
    return new TestingModuleBuilder(isMetadata(root) ? { module: RootTestModule, ...root } : root);
  },
};
