import { constants } from 'node:os';
import type { Class, DynamicModule, ModuleRef, RequestScope, Token } from '@bunavel/core';
import { type Container, runAfterShutdown } from '@bunavel/core/internal';
import type { GetOptions } from '../interfaces/application-context-options.interface';
import { SHUTDOWN_CONTROLLER } from '../shutdown/shutdown.constants';
import type { ContextHost } from './application.types';
import { ModuleSelection } from './module-selection';

const NO_HOST: ContextHost = { prepare: () => {}, stop: () => undefined };

/** A repeat signal this soon after the first is taken as the same Ctrl-C (terminal plus forward). */
const REPEAT_SIGNAL_WINDOW_MS = 1500;

/**
 * The application without HTTP: provider lookup, init() and the shutdown sequence. Application
 * extends it and plugs route compilation and the server into init() and close() through a
 * ContextHost.
 */
export class ApplicationContext {
  /**
   * How long close() waits for in-flight requests before forcing connections shut, and then
   * for request scopes still held by work an abort left running (0 or less: no wait); scopes
   * still held after that end at once. As a positive number it also caps how long one
   * request's scope waits for such work (then it ends with a warning); otherwise that cap is
   * 30 s, so held work always ends.
   */
  shutdownTimeout = 10_000;
  /**
   * How long close() waits for `beforeShutdown` hooks before going on with shutdown anyway
   * (logged). Default 30_000; Infinity waits forever. Keep pre-stop delays below it.
   */
  beforeShutdownTimeout = 30_000;
  private initializing: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private readonly shutdownController: AbortController;
  /** Request scopes that resolve() without a scope made, ended by close(). */
  private readonly scopes = new Set<RequestScope>();
  /** Set once close() has ended those scopes. */
  private scopesEnded = false;
  /** Lookups from the root module: get(), resolve() and select(). */
  protected readonly selection: ModuleSelection;

  constructor(
    protected readonly container: Container,
    protected readonly root: ModuleRef,
    private readonly host: ContextHost = NO_HOST,
  ) {
    // Registered by bootstrap(): every entry point (Bunavel.create, the testing module) shares
    // it, and an app built without it fails here rather than never aborting SHUTDOWN_SIGNAL.
    this.shutdownController = root.get(SHUTDOWN_CONTROLLER);
    this.selection = new ModuleSelection(container, root, {
      scopes: this.scopes,
      assertOpen: (method) => {
        if (this.scopesEnded)
          throw new Error(
            `${method}: the application has closed its request scopes (pass a RequestScope of your own)`,
          );
      },
    });
  }

  /**
   * A singleton (or a new transient) by token, as the root module sees it, else from any
   * module of the app (a provider that isn't exported included); `{ strict: true }`: only the
   * root module's own providers. In a testing module, a token no module provides goes to the
   * mocker.
   */
  get<T>(token: Token<T>, options?: GetOptions): T {
    return this.selection.get(token, options);
  }

  /**
   * One module of the app: `app.select(UsersModule).get(UsersRepo, { strict: true })`. For a
   * class imported more than once as dynamic modules, pass the DynamicModule object imported.
   */
  select(module: Class | DynamicModule): ModuleSelection {
    return this.selection.select(module);
  }

  /**
   * A request-scoped or transient provider, found as get() finds it:
   * `app.resolve(Svc, new RequestScope(fakeRequest))`. Pass the same scope to share instances
   * and end it with `scope.end()` to run onRequestDestroy hooks (an ended scope can't resolve
   * anything more). Without `scope`, each call gets a fresh one; those with onRequestDestroy
   * hooks are kept until close() ends them, so code that runs for the app's whole life should
   * pass its own scope. Singletons come back as they are.
   */
  resolve<T>(token: Token<T>, scope?: RequestScope, options?: GetOptions): T {
    return this.selection.resolve(token, scope, options);
  }

  /**
   * Compile routes, run onModuleInit for enhancers created during compilation,
   * then onApplicationBootstrap. Idempotent. listen() calls it; call it directly
   * for apps without HTTP (queue workers, cron-only processes).
   */
  init(): Promise<void> {
    if (this.closing) return Promise.reject(new Error('Application is closing'));

    // A failed init is not cached, so it can be retried (hooks that already succeeded don't run again).
    return (this.initializing ??= this.runInit().catch((error: unknown) => {
      this.initializing = undefined;
      throw error;
    }));
  }

  private async runInit(): Promise<void> {
    this.host.prepare();
    await this.container.runHook('onModuleInit');
    await this.container.runHook('onApplicationBootstrap');
  }

  enableShutdownHooks(signals: NodeJS.Signals[] = ['SIGTERM', 'SIGINT']): this {
    let first: number | undefined;

    for (const s of signals) {
      process.on(s, () => {
        const now = Date.now();

        // A repeat within the window (the terminal's Ctrl-C plus a forwarded one) waits for the
        // same shutdown: close() is idempotent. A later one means the user gave up waiting.
        if (first !== undefined && now - first > REPEAT_SIGNAL_WINDOW_MS) {
          console.error('[bunavel] forced exit: shutdown still running');
          process.exit(128 + (constants.signals[s] ?? 0));
        }

        first ??= now;
        this.close(s)
          .catch((error: unknown) => console.error('[bunavel] Error during shutdown:', error))
          .finally(() => process.exit(0));
      });
    }

    return this;
  }

  /** Graceful shutdown. Safe to call more than once; every caller awaits the same run. */
  close(signal?: string): Promise<void> {
    return (this.closing ??= this.shutdown(signal));
  }

  /** `await using app = await Bunavel.create(AppModule)` closes it as the block ends. */
  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  /** Ends the scopes resolve() made, running their onRequestDestroy hooks. */
  private endScopes(): Promise<void> | undefined {
    this.scopesEnded = true;

    if (this.scopes.size === 0) return undefined;

    const pending: Promise<void>[] = [];

    for (const scope of this.scopes) {
      const ended = scope.end();

      if (ended) pending.push(ended);
    }

    this.scopes.clear();

    return pending.length > 0 ? Promise.all(pending).then(() => {}) : undefined;
  }

  /** The beforeShutdown phase, bounded by beforeShutdownTimeout so a hung hook can't stall close(). */
  private async runBeforeShutdown(signal: string | undefined): Promise<void> {
    const hooks = this.container.runHook('beforeShutdown', signal, {
      isolate: true,
      concurrent: true,
    });
    const ms = this.beforeShutdownTimeout;

    // setTimeout clamps delays above 2^31-1 ms (and Infinity) to ~1 ms: those mean no limit.
    if (!(Number.isFinite(ms) && ms >= 0 && ms <= 2 ** 31 - 1)) return hooks;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), ms);
    });

    try {
      if (await Promise.race([hooks.then(() => false), timedOut]))
        console.error(
          `[bunavel] beforeShutdown hooks still running after ${ms}ms (beforeShutdownTimeout); continuing shutdown`,
        );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * SHUTDOWN_SIGNAL aborts, beforeShutdown (all at once), then onModuleDestroy →
   * beforeApplicationShutdown → stop the server → onApplicationShutdown. Those phases run in
   * reverse construction order (dependents before dependencies), and a throwing hook never
   * skips the rest. Work that needs open connections (draining jobs) belongs in
   * beforeApplicationShutdown; closing connections belongs in onApplicationShutdown.
   */
  private async shutdown(signal?: string): Promise<void> {
    // Tell bootstrap hooks still waiting on something outside the app to stop waiting.
    this.shutdownController.abort(signal ?? 'close');
    // Let an in-flight init()/listen() settle first, so it can't bind a port after we stop.
    await this.initializing?.catch(() => {});
    await this.runBeforeShutdown(signal);
    await this.container.runHook('onModuleDestroy', undefined, { reverse: true, isolate: true });
    await this.container.runHook('beforeApplicationShutdown', signal, {
      reverse: true,
      isolate: true,
    });
    const stopping = this.host.stop(this.shutdownTimeout);

    if (stopping) await stopping;

    // Scopes resolve() made end while the connections their onRequestDestroy hooks use are open.
    const ending = this.endScopes();

    if (ending) await ending;

    await this.container.runHook('onApplicationShutdown', signal, { reverse: true, isolate: true });
    // Last, after every app hook: what they log is still written (the logger closes here).
    await runAfterShutdown(this.container, signal);
  }
}
