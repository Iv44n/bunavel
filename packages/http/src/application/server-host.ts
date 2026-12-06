import type { ModuleRef } from '@bunavel/core';
import type { Server, TLSOptions } from 'bun';
import type { Routes } from '../http/router/router';
import type { ListenOptions } from '../listen';
import { SHUTDOWN_CONTROLLER } from '../shutdown/shutdown.constants';
import { uncaught } from '../utils/uncaught';
import type { CompiledGateway } from '../ws/gateway/gateway.types';
import { createWebSocketHandler, type WebSocketRuntime } from '../ws/gateway/websocket-handler';
import { WsServer } from '../ws/server';

/** What listen() hands to Bun.serve, besides the options. */
export type ServeInput = {
  tls: TLSOptions | TLSOptions[] | undefined;
  gateways: CompiledGateway[];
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
    const ws = (this.ws = createWebSocketHandler(input.gateways, wsServer, (e, where) =>
      console.error(`[bunavel] Unhandled error in ${where}:`, e),
    ));
    // Always configured: an idle websocket handler costs nothing until a gateway upgrades.
    this.server = Bun.serve({
      // Leaving port unset lets Bun read $BUN_PORT / $PORT / $NODE_PORT (Cloud Run, Render, Fly...).
      port: opts.port,
      hostname: opts.hostname,
      reusePort: opts.reusePort ?? false,
      idleTimeout: opts.idleTimeout,
      development: opts.development ?? process.env.NODE_ENV !== 'production',
      maxRequestBodySize: opts.maxRequestBodySize,
      tls: input.tls,
      routes: input.routes,
      fetch: input.fetch,
      error: uncaught,
      websocket: ws.handler,
    }) as Server<unknown>;
    wsServer.attach(this.server);
    return this.server;
  }

  /** Hands the running server a new route table (fetch, error and websocket stay). */
  reload(routes: Routes): void {
    this.server?.reload({ routes } as Parameters<Server<unknown>['reload']>[0]);
  }

  /** Stops accepting requests, waiting up to `timeout` ms for in-flight ones. Undefined if not listening. */
  stop(timeout: number): Promise<void> | undefined {
    const server = this.server;
    return server ? this.stopServer(server, timeout) : undefined;
  }

  private async stopServer(server: Server<unknown>, timeout: number): Promise<void> {
    // Open websockets would keep stop() pending forever.
    this.ws?.closeAll(1001, 'Server shutting down');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // setTimeout clamps delays above 2^31-1 ms (and Infinity) to ~1 ms, so those mean "no timeout".
      const bounded = Number.isFinite(timeout) && timeout <= 2 ** 31 - 1;
      const timedOut = new Promise<true>((resolve) => {
        if (bounded) timer = setTimeout(() => resolve(true), timeout);
      });
      const forced = await Promise.race([server.stop().then(() => false), timedOut]);
      if (forced) await server.stop(true);
    } catch (error) {
      console.error('[bunavel] Error stopping the server:', error);
    } finally {
      // Cleared as soon as the stop settles, so it can't keep the process alive.
      clearTimeout(timer);
      (this.root.get(WsServer) as WsServer).attach(undefined);
    }
  }
}
