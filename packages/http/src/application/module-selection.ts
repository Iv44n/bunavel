import { type Class, type DynamicModule, RequestScope, Scope, type Token } from '@bunavel/core';
import {
  type Container,
  isDynamicModule,
  type ModuleRef,
  type ProviderRecord,
  tokenName,
} from '@bunavel/core/internal';
import type { GetOptions } from '../interfaces/application-context-options.interface';

/** @internal What every selection of one context shares. */
export interface SelectionState {
  /** Request scopes resolve() made that have onRequestDestroy hooks to run at close(). */
  readonly scopes: Set<RequestScope>;
  /** Throws once close() has ended the scopes resolve() made: a new one would never end. */
  assertOpen(method: string): void;
}

/**
 * One module of an app, as `app.select(Module)` hands it out: get() and resolve() look from
 * inside it, and select() goes on to another module.
 */
export class ModuleSelection {
  /** @internal */
  constructor(
    protected readonly container: Container,
    /** The module lookups start from. */
    readonly moduleRef: ModuleRef,
    protected readonly state: SelectionState,
  ) {}

  /**
   * A singleton (or a new transient) by token. By default the token is looked up as this
   * module sees it (its own providers, its imports' exports, global modules), then as a mock
   * a testing module already injected, then among the other modules' providers, where more
   * than one match is an error (select() the module), then through a testing module's
   * mocker. `{ strict: true }` looks only at this module's own providers. Request-scoped
   * providers need resolve().
   */
  get<T>(token: Token<T>, options?: GetOptions): T {
    const record = this.lookup(token, options?.strict === true);

    if (!record)
      throw new Error(
        `Cannot find ${tokenName(token)} in ${this.moduleRef.name} or any other module of the app. Is it listed in providers?`,
      );

    return this.container.resolve(record) as T;
  }

  /**
   * A request-scoped or transient provider, found as get() finds it. Singletons come back as
   * they are, and a class nothing provides is built on its own in this module's injection
   * context (as `moduleRef.resolve()` does). Without `scope`, each call gets a fresh scope
   * (fresh instances); one with onRequestDestroy hooks is kept until close() ends it, so code
   * that runs for the app's whole life (a server, a worker loop) should pass its own
   * `new RequestScope(request)` and end it with `scope.end()`.
   */
  resolve<T>(token: Token<T>, scope?: RequestScope, options?: GetOptions): T {
    if (scope !== undefined && !(scope instanceof RequestScope))
      throw new Error(`resolve(${tokenName(token)}): scope must be a RequestScope`);

    const record = this.lookup(token, options?.strict === true, false);

    // A singleton needs no scope at all.
    if (record && !record.requestBound && record.scope !== Scope.TRANSIENT)
      return this.container.resolve(record) as T;

    const resolveIn = (s: RequestScope): T =>
      record ? (this.container.resolveIn(s, record) as T) : this.moduleRef.resolve(token, s);

    if (scope) return resolveIn(scope);

    this.state.assertOpen(`resolve(${tokenName(token)})`);
    const own = new RequestScope();
    const instance = resolveIn(own);

    // Kept for close() only when ending it has work to do.
    if (own.destroyable?.length) this.state.scopes.add(own);

    return instance;
  }

  /**
   * Another module of the app: by class, or by the DynamicModule object it was imported as
   * (to tell apart several `forFeature()` instances of one class). Lookups from it see what
   * that module sees: `app.select(UsersModule).get(UsersRepo, { strict: true })`.
   */
  select(module: Class | DynamicModule): ModuleSelection {
    if (isDynamicModule(module)) {
      const ref = this.container.moduleFor(module);

      if (!ref)
        throw new Error(
          `select(${module.module.name}): that dynamic module object isn't imported by this app (pass the same object the imports list holds)`,
        );

      return new ModuleSelection(this.container, ref, this.state);
    }

    const found = this.container.modules.filter((m) => m.type === module);

    if (found.length === 0)
      throw new Error(
        `select(${module.name}): ${module.name} is not a module of this app (is it imported?)`,
      );

    if (found.length > 1)
      throw new Error(
        `select(${module.name}): the app has ${found.length} instances of ${module.name} (dynamic modules); pass the DynamicModule object it was imported as`,
      );

    return new ModuleSelection(this.container, found[0]!, this.state);
  }

  /** The record get() and resolve() use, or undefined when nothing provides the token. */
  private lookup(token: Token, strict: boolean, mocker = true): ProviderRecord | undefined {
    const ref = this.moduleRef;

    if (strict) {
      const own = ref.records.get(token);

      if (own) return own;

      throw new Error(
        `Cannot find ${tokenName(token)} among the providers of ${ref.name} (strict: true looks only at the module's own providers)`,
      );
    }

    // A mock the testing module already injected comes before the other modules' providers,
    // so get() returns the instance its dependents got.
    const visible = ref.find(token) ?? this.container.mocks.get(token);

    if (visible) return visible;

    // One pass, stopping at a second holder.
    let holder: ModuleRef | undefined;

    for (const m of this.container.modules) {
      if (!m.records.has(token)) continue;

      if (holder) throw this.ambiguous(token);

      holder = m;
    }

    if (holder) return holder.records.get(token);

    // A testing module's mocker stands in only for what no module provides. resolve() leaves it
    // to moduleRef.resolve(), which asks it before building a class on its own: asked once.
    return mocker ? this.container.mock(token, ref) : undefined;
  }

  private ambiguous(token: Token): Error {
    const holders = this.container.modules.filter((m) => m.records.has(token));

    return new Error(
      `${tokenName(token)} is provided by ${holders.length} modules (${holders.map((m) => m.name).join(', ')}) and none of them is visible from ${this.moduleRef.name}: select() the one you mean`,
    );
  }
}
