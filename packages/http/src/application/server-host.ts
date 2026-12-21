import { instrumentationOf, runDetached } from '@bunavel/core/internal';
import type { ModuleRef } from '@bunavel/core';
import type { Server, TLSOptions } from 'bun';
import { isClusterWorker } from '../cluster/cluster-worker';
import type { HeldScopes } from '../http/compiler/held-scopes';
import { nativeRoutes } from '../http/compiler/static-route';
import type { Routes } from '../http/router/router';
import type { ListenOptions } from '../listen';
import { SHUTDOWN_CONTROLLER } from '../shutdown/shutdown.constants';
import { uncaught } from '../utils/uncaught';
import type { CompiledGateway } from '../ws/gateway/gateway.types';
import { createWebSocketHandler, type WebSocketRuntime } from '../ws/gateway/websocket-handler';
import { WsServer } from '../ws/server';

/** How often a stopping server checks whether anything is still in flight. */
const IDLE_POLL_MS = 10;
/** Consecutive idle checks (about 50 ms) before leftover connections are closed. */
const IDLE_POLLS = 5;

/** What listen() hands to Bun.serve, besides the options. */
export type ServeInput = {
  tls: TLSOptions | TLSOptions[] | undefined;
  gateways: CompiledGateway[];
  /** Where closed connections' scopes wait for the work their messages hold. */
  held: HeldScopes;
  routes: Routes;
  fetch: (req: Request, server: Server<unknown>) => Response | Promise<Response>;
};

/** The Bun server behind listen(): starts it, and stops it during close(). */
export class ServerHost {
  private server: Server<unknown> | undefined;
  private ws: WebSocketRuntime | undefined;

  constructor(private readonly root: ModuleRef) {}

  start(opts: ListenOptions, input: ServeInput): Server<unknown> {
    // close() may have been called while init() was running (it aborts the controller first).
    // Read the framework's own controller, not the SHUTDOWN_SIGNAL token, which users and
    // tests may override with a signal of their own.
    if ((this.root.get(SHUTDOWN_CONTROLLER) as AbortController).signal.aborted)
      throw new Error('Application was closed before it started listening');

    const wsServer = this.root.get(WsServer) as WsServer;
    const ws = (this.ws = createWebSocketHandler(
      input.gateways,
      wsServer,
      (e, where) => {
        const logger = instrumentationOf(this.root)?.logger;

        if (logger) logger.forContext('bunavel:ws').error(`Unhandled error in ${where}`, e);
        else console.error(`[bunavel] Unhandled error in ${where}:`, e);
      },
      input.held,
    ));

    // Always configured: an idle websocket handler costs nothing until a gateway upgrades.
    // Detached: handlers keep the async context Bun.serve() ran in (a bootstrap span).
    this.server = runDetached(() =>
      Bun.serve({
        // Leaving port unset lets Bun read $BUN_PORT / $PORT / $NODE_PORT (Cloud Run, Render, Fly...).
        port: opts.port,
        hostname: opts.hostname,
        // Workers of Bunavel.cluster() share their port by default. Always explicit: Bun no
        // longer turns it on for `development: false`.
        reusePort: opts.reusePort ?? isClusterWorker(),
        idleTimeout: opts.idleTimeout,
        // Explicit: Bun's own default is production unless --hot or --watch.
        development: opts.development ?? process.env.NODE_ENV !== 'production',
        maxRequestBodySize: opts.maxRequestBodySize,
        tls: input.tls,
        routes: nativeRoutes(input.routes),
        fetch: input.fetch,
        error: uncaught,
        websocket: ws.handler,
      }),
    ) as Server<unknown>;
    ws.start();
    wsServer.attach(
      this.server,
      input.gateways.map((g) => g.path),
    );

    return this.server;
  }

  /**
   * Starts the server. Broadcasts reach other instances from the first connection on: the
   * WebSocket adapter (see app.useWebSocketAdapter()) is subscribed before Bun.serve accepts,
   * and closed again if the server can't start.
   */
  async listen(opts: ListenOptions, input: ServeInput): Promise<Server<unknown>> {
    const wsServer = this.root.get(WsServer) as WsServer;

    await wsServer.openAdapter();

    try {
      return this.start(opts, input);
    } catch (error) {
      await wsServer.closeAdapter();
      throw error;
    }
  }

  /** Hands the running server a new route table (fetch, error and websocket stay). */
  reload(routes: Routes): void {
    this.server?.reload({ routes: nativeRoutes(routes) } as Parameters<
      Server<unknown>['reload']
    >[0]);
  }

  /** Stops accepting requests, waiting up to `timeout` ms for in-flight ones. Undefined if not listening. */
  stop(timeout: number): Promise<void> | undefined {
    const server = this.server;

    return server ? this.stopServer(server, timeout) : undefined;
  }

  /**
   * A graceful stop, then a forced one once nothing is in flight. Bun's graceful stop() also
   * waits on a connection whose response is sent but whose request body was never read to the
   * end (a 413, a guard's 401, a handler that ignores the body): no request is pending there,
   * yet stop() would wait until the idle timeout. Bun counts every response still being
   * written (streams, static files) in `pendingRequests`, and open sockets in
   * `pendingWebSockets`, so once both stay 0 for ~50 ms the remaining connections have nothing
   * to finish.
   */
  private async stopServer(server: Server<unknown>, timeout: number): Promise<void> {
    // Open websockets would keep stop() pending forever.
    this.ws?.closeAll(1001, 'Server shutting down');
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Ends the idle check once the stop has settled either way.
    const done = new AbortController();

    try {
      // setTimeout clamps delays above 2^31-1 ms (and Infinity) to ~1 ms, so those mean "no timeout".
      const bounded = Number.isFinite(timeout) && timeout <= 2 ** 31 - 1;
      const timedOut = new Promise<'timeout'>((resolve) => {
        if (bounded) timer = setTimeout(() => resolve('timeout'), timeout);
      });
      const graceful = server.stop().then(() => 'stopped' as const);
      const idle = (async () => {
        // Look only after a settle window: a request already on the wire (in the kernel
        // buffer) is dispatched, and counted, a moment after stop() is called.
        let quiet = 0;

        while (!done.signal.aborted && quiet < IDLE_POLLS) {
          await Bun.sleep(IDLE_POLL_MS);
          quiet = server.pendingRequests > 0 || server.pendingWebSockets > 0 ? 0 : quiet + 1;
        }

        return 'idle' as const;
      })();
      const outcome = await Promise.race([graceful, idle, timedOut]);

      // Only leftover connections remain (or the timeout passed): close them now.
      if (outcome !== 'stopped') await server.stop(true);

      // Then the handleDisconnect hooks still running (closeAll() set them off), within the
      // same timeout: onApplicationShutdown hooks close what they use (Redis, a database).
      // A timeout of 0 or less doesn't wait for them, as for held request scopes.
      const disconnects = timeout > 0 ? this.ws?.disconnects() : undefined;

      if (disconnects && (await Promise.race([disconnects, timedOut])) === 'timeout')
        console.error(
          `[bunavel] handleDisconnect hooks still running after ${timeout}ms (shutdownTimeout); continuing shutdown`,
        );
    } catch (error) {
      console.error('[bunavel] Error stopping the server:', error);
    } finally {
      done.abort();
      // Cleared as soon as the stop settles, so it can't keep the process alive.
      clearTimeout(timer);
      const wsServer = this.root.get(WsServer) as WsServer;

      wsServer.attach(undefined);

      try {
        await wsServer.closeAdapter();
      } catch (error) {
        console.error('[bunavel] Error closing the WebSocket adapter:', error);
      }
    }
  }
}
