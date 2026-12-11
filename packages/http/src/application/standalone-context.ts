import type { Class, DynamicModule, ModuleRef, RequestScope, Token } from '@bunavel/core';
import type { Container } from '@bunavel/core/internal';
import type { GetOptions } from '../interfaces/application-context-options.interface';
import { ApplicationContext } from './application-context';
import { ModuleSelection } from './module-selection';

/**
 * The app without a server, for scripts, one-off jobs, migrations, CLI commands and workers:
 * every provider, every lifecycle hook, and modules that work in the background (queue
 * workers, schedules, workflow workers, outbox relays, webhook dispatchers, microservice
 * clients, Inngest Connect) running until close(), which drains them as it would an HTTP app.
 *
 *   await using ctx = await Bunavel.createApplicationContext(AppModule);
 *   await ctx.get(ReportService).sendDaily();
 *   // close() runs as the block ends
 */
export class StandaloneApplicationContext extends ApplicationContext {
  private readonly scopes = new Set<RequestScope>();
  private readonly selection: ModuleSelection;
  /** Set once close() has ended the scopes resolve() made. */
  private scopesEnded = false;

  /** @internal Built by `Bunavel.createApplicationContext()`. */
  constructor(container: Container, root: ModuleRef) {
    super(container, root, {
      prepare: () => {},
      // close()'s step after beforeApplicationShutdown: scopes resolve() made end while the
      // connections their onRequestDestroy hooks may use are still open.
      stop: () => this.endScopes(),
    });
    this.selection = new ModuleSelection(container, root, {
      scopes: this.scopes,
      assertOpen: (method) => {
        if (this.scopesEnded)
          throw new Error(
            `${method}: the application context has closed its request scopes (pass a RequestScope of your own)`,
          );
      },
    });
  }

  /**
   * A singleton (or a new transient) by token, as the root module sees it, else from any
   * module of the app; `{ strict: true }`: only the root module's own providers.
   */
  override get<T>(token: Token<T>, options?: GetOptions): T {
    return this.selection.get(token, options);
  }

  /**
   * A request-scoped or transient provider. Without `scope`, every call gets a fresh scope
   * (fresh instances) that close() ends; pass your own `new RequestScope(request)` to share
   * instances and end it yourself with `scope.end()`.
   */
  override resolve<T>(token: Token<T>, scope?: RequestScope, options?: GetOptions): T {
    return this.selection.resolve(token, scope, options);
  }

  /**
   * One module of the app: `ctx.select(UsersModule).get(UsersRepo, { strict: true })`. For a
   * class imported more than once as dynamic modules, pass the DynamicModule object imported.
   */
  select(module: Class | DynamicModule): ModuleSelection {
    return this.selection.select(module);
  }

  /** Graceful shutdown (see ApplicationContext.close()). */
  override close(signal?: string): Promise<void> {
    return super.close(signal);
  }

  /** `await using ctx = await Bunavel.createApplicationContext(AppModule)` closes it at the block's end. */
  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  private endScopes(): Promise<void> | undefined {
    this.scopesEnded = true;
    const pending: Promise<void>[] = [];

    for (const scope of this.scopes) {
      const ended = scope.end();

      if (ended) pending.push(ended);
    }

    this.scopes.clear();

    return pending.length > 0 ? Promise.all(pending).then(() => {}) : undefined;
  }
}
