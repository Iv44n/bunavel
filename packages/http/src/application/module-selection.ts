import { type Class, type DynamicModule, RequestScope, Scope, type Token } from '@bunavel/core';
import { type Container, isDynamicModule, type ModuleRef, tokenName } from '@bunavel/core/internal';
import type { GetOptions } from '../interfaces/application-context-options.interface';

/** @internal What every selection of one context shares. */
export interface SelectionState {
  /** Request scopes resolve() made that have onRequestDestroy hooks to run at close(). */
  readonly scopes: Set<RequestScope>;
  /** Throws once close() has ended the scopes resolve() made: a new one would never end. */
  assertOpen(method: string): void;
}

/**
 * One module of an app, as `ctx.select(Module)` hands it out: get() and resolve() look from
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
   * module sees it (its own providers, its imports' exports, global modules), then among the
   * other modules' providers, where more than one match is an error (select() the module).
   * `{ strict: true }` looks only at this module's own providers. Request-scoped providers
   * need resolve().
   */
  get<T>(token: Token<T>, options?: GetOptions): T {
    return this.container.resolve(this.find(token, options?.strict === true)) as T;
  }

  /**
   * A request-scoped or transient provider. Without `scope`, each call gets a fresh scope (so
   * fresh instances), ended by close() (its onRequestDestroy hooks run then); pass a scope
   * to share instances between calls and end it yourself. Singletons come back as they are.
   */
  resolve<T>(token: Token<T>, scope?: RequestScope, options?: GetOptions): T {
    if (scope !== undefined && !(scope instanceof RequestScope))
      throw new Error(`resolve(${tokenName(token)}): scope must be a RequestScope`);

    const record = this.find(token, options?.strict === true);

    // A singleton needs no scope at all.
    if (!record.requestBound && record.scope !== Scope.TRANSIENT)
      return this.container.resolve(record) as T;

    if (scope) return this.container.resolveIn(scope, record) as T;

    this.state.assertOpen(`resolve(${tokenName(token)})`);
    const own = new RequestScope();
    const instance = this.container.resolveIn(own, record) as T;

    // Kept for close() only when ending it has work to do.
    if (own.destroyable?.length) this.state.scopes.add(own);

    return instance;
  }

  /**
   * Another module of the app: by class, or by the DynamicModule object it was imported as
   * (to tell apart several `forFeature()` instances of one class). Lookups from it see what
   * that module sees: `ctx.select(UsersModule).get(UsersRepo, { strict: true })`.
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

  private find(token: Token, strict: boolean) {
    const ref = this.moduleRef;

    if (strict) {
      const own = ref.records.get(token);

      if (own) return own;

      throw new Error(
        `Cannot find ${tokenName(token)} among the providers of ${ref.name} (strict: true looks only at the module's own providers)`,
      );
    }

    const visible = ref.find(token);

    if (visible) return visible;

    const holders = this.container.modules.filter((m) => m.records.has(token));

    if (holders.length === 1) return holders[0]!.records.get(token)!;

    if (holders.length > 1)
      throw new Error(
        `${tokenName(token)} is provided by ${holders.length} modules (${holders.map((m) => m.name).join(', ')}) and none of them is visible from ${ref.name}: select() the one you mean`,
      );

    throw new Error(
      `Cannot find ${tokenName(token)} in ${ref.name} or any other module of the app. Is it listed in providers?`,
    );
  }
}
