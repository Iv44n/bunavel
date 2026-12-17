import { inject, ModuleRef } from '@bunavel/core';
import { SHUTDOWN_SIGNAL } from '@bunavel/http';
import type { InngestFunction } from 'inngest';
import { serve } from './utils/peers';
import type { ConnectionState, WorkerConnection } from 'inngest/connect';
import { startConnection } from './connect/start-connection';
import { Inngest } from './inngest.client';
import { INNGEST_OPTIONS } from './inngest.constants';
import { collectFunctions } from './inngest.explorer';
import type { ConnectHandle } from './interfaces/connect-handle.interface';
import { envOptIn } from './utils/env-opt-in';

/**
 * Every function this app serves: the `functions` option and the `@InngestFunction`
 * methods, collected at bootstrap. The serve handler is built from them then.
 */
export class InngestRegistry {
  private readonly moduleRef = inject(ModuleRef);
  private readonly options = inject(INNGEST_OPTIONS);
  private readonly client = inject(Inngest);
  private readonly shutdown = inject(SHUTDOWN_SIGNAL);
  private readonly byId = new Map<string, InngestFunction.Any>();
  private handler: ((req: Request) => Promise<Response>) | undefined;
  private collected = false;
  private conn: ConnectHandle | undefined;

  /** The served functions, in registration order. */
  list(): InngestFunction.Any[] {
    return [...this.byId.values()];
  }

  /** A served function by its `id` (without the app prefix). */
  get(id: string): InngestFunction.Any | undefined {
    return this.byId.get(id);
  }

  /** The SDK's serve handler; mounted at `path` unless that is null. */
  fetch(req: Request): Promise<Response> {
    if (!this.handler)
      return Promise.resolve(
        Response.json(
          { message: 'Inngest functions are registered at bootstrap (app.init() / app.listen())' },
          { status: 503 },
        ),
      );

    // The SDK resolves req.url against `https://${Host}`, which throws without a Host header
    // (in-process app.handle() requests): give it the URL's own host.
    if (!req.headers.has('host')) {
      const headers = new Headers(req.headers);

      headers.set('host', new URL(req.url).host);
      req = new Request(req, { headers });
    }

    return this.handler(req);
  }

  /**
   * With `mode: 'connect'`: the SDK's worker connection once it is first active (undefined
   * before that, and in serve mode). It has `state`, `connectionId` and `getDebugState()`.
   */
  get connection(): WorkerConnection | undefined {
    return this.conn?.connection;
  }

  /**
   * With `mode: 'connect'`: `'CONNECTING'` until the first connection is up, then the SDK's
   * state (`'ACTIVE'`, `'RECONNECTING'`, `'CLOSING'`, `'CLOSED'`...). Undefined in serve mode
   * and before bootstrap. `=== 'ACTIVE'` makes a readiness check.
   */
  get connectionState(): `${ConnectionState}` | undefined {
    return this.conn?.state();
  }

  /**
   * With `mode: 'connect'`: resolves once the worker connection is first active. Rejects if
   * the SDK gives up (it retries network and auth failures forever) or the app closes first.
   */
  connected(): Promise<WorkerConnection> {
    if (!this.conn)
      return Promise.reject(
        new Error(
          this.options.mode === 'connect'
            ? 'Inngest Connect starts at bootstrap (app.init() / app.listen())'
            : "InngestModule isn't in connect mode (mode: 'connect')",
        ),
      );

    return this.conn.ready;
  }

  async onApplicationBootstrap(): Promise<void> {
    const mode: unknown = this.options.mode;

    if (mode !== undefined && mode !== 'serve' && mode !== 'connect')
      throw new Error(`InngestModule: mode must be 'serve' or 'connect', got ${String(mode)}`);

    if (mode !== 'connect' && this.options.connect)
      throw new Error("InngestModule: `connect` options need mode: 'connect'");

    this.collect();
    // Built in connect mode too: `path` may mount the HTTP handler alongside.
    this.handler ??= serve({
      ...this.options.serve,
      // The SDK accepts unsigned PUTs in cloud mode by default and registers the URL built
      // from the request's Host: anyone could point Inngest at another host. Only signed
      // requests (Inngest Cloud's syncs are signed) get through unless the app opts in.
      // Always an explicit boolean: the SDK treats an env value it can't parse ("", "yes")
      // as unset and defaults to true.
      enableUnauthedSync:
        this.options.serve?.enableUnauthedSync ??
        envOptIn(process.env.INNGEST_ENABLE_UNAUTHED_SYNC),
      client: this.client,
      functions: this.list(),
    });

    if (this.options.mode !== 'connect' || this.conn) return;

    const conn = startConnection(this.client, this.list(), this.options.connect);

    this.conn = conn;

    if (!this.options.connect?.failOnError) return;

    // app.close() during boot waits for init(): stop waiting (and connecting) then, or a close
    // while Inngest is unreachable would hang as long as the outage lasts.
    const abort = () => void conn.close();

    if (this.shutdown.aborted) abort();
    else this.shutdown.addEventListener('abort', abort, { once: true });

    try {
      await conn.ready;
    } catch (error) {
      // A retried init() starts a new connection (unless the app is closing).
      if (!this.shutdown.aborted) this.conn = undefined;

      throw new Error(
        `Inngest Connect failed to connect: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    } finally {
      this.shutdown.removeEventListener('abort', abort);
    }
  }

  /**
   * With `mode: 'connect'`: stop taking new steps and wait for in-flight ones (up to
   * `connect.shutdownTimeout`), while the rest of the app is still up.
   */
  async beforeApplicationShutdown(): Promise<void> {
    await this.conn?.close();
  }

  /**
   * Collect the functions; idempotent. Bootstrap calls it, and so does
   * `@bunavel/inngest/testing`, which runs functions without bootstrapping the app.
   * @internal
   */
  collect(): void {
    if (this.collected) return;

    const functions = collectFunctions(this.options, this.moduleRef.container.modules, this.client);

    // Only after every check passed, so a failed boot can be retried cleanly.
    for (const fn of functions) this.byId.set(fn.opts.id, fn);

    this.collected = true;
  }
}
