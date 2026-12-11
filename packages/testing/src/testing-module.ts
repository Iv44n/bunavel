import { Application } from '@bunavel/http';
import { RequestScope, type Token } from '@bunavel/core';
import { type Container, type ModuleRef, tokenName } from '@bunavel/core/internal';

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

  /**
   * Returns this, so test setups that call it keep working: the testing module already is the
   * app.
   */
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
