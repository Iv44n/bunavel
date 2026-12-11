import type { Class, ModuleImport, Provider, Token } from '@bunavel/core';
import type {
  CanActivate,
  Context,
  EnhancerContext,
  ExceptionFilter,
  Interceptor,
} from '@bunavel/http';
import { Container } from '@bunavel/core/internal';
import { bootstrap } from '@bunavel/http/internal';
import { checkScanned } from './check-scanned';
import type { MockFactory } from './interfaces/mock-factory.interface';
import type { ModuleKey } from './interfaces/module-key.interface';
import type { OverrideFactory } from './interfaces/override-factory.interface';
import { TestingModule } from './testing-module';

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

  /**
   * Replace a guard class everywhere it is used: `@UseGuards()`, `useGlobalGuards()`, providers.
   * Guards of any context (`CanActivate<RpcContext>` on message handlers too).
   */
  overrideGuard<C extends EnhancerContext = Context>(
    guard: Class<CanActivate<C>>,
  ): OverrideEnhancerBy<CanActivate<C>> {
    return this.enhancer(guard);
  }

  /** Replace an interceptor class everywhere it is used. */
  overrideInterceptor<C extends EnhancerContext = Context>(
    interceptor: Class<Interceptor<C>>,
  ): OverrideEnhancerBy<Interceptor<C>> {
    return this.enhancer(interceptor);
  }

  /**
   * Replace an exception filter class everywhere it is used. The replacement's own
   * `@Catch()` decides what it catches (none: everything).
   */
  overrideFilter<C extends EnhancerContext = Context>(
    filter: Class<ExceptionFilter<unknown, C>>,
  ): OverrideEnhancerBy<ExceptionFilter<unknown, C>> {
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
