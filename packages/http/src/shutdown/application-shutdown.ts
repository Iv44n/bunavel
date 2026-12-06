import { RouteTable } from '../application/route-table';
import { WsServer } from '../ws/server';

export abstract class ApplicationShutdown extends RouteTable {
  enableShutdownHooks(signals: NodeJS.Signals[] = ['SIGTERM', 'SIGINT']): this {
    for (const s of signals) {
      process.once(s, () => {
        // close() is idempotent: a second signal waits for the same shutdown.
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

  /**
   * SHUTDOWN_SIGNAL aborts, beforeShutdown (all at once), then Nest's order: onModuleDestroy →
   * beforeApplicationShutdown → stop the server → onApplicationShutdown. Those phases run
   * in reverse construction order (dependents before dependencies), and a throwing hook
   * never skips the rest.
   * Work that needs open connections (draining jobs) belongs in
   * beforeApplicationShutdown; closing connections belongs in onApplicationShutdown.
   */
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
    const server = this.server;
    if (server) {
      // Open websockets would keep stop() pending forever.
      this.ws?.closeAll(1001, 'Server shutting down');
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // setTimeout clamps delays above 2^31-1 ms (and Infinity) to ~1 ms, so those mean "no timeout".
        const bounded =
          Number.isFinite(this.shutdownTimeout) && this.shutdownTimeout <= 2 ** 31 - 1;
        const timedOut = new Promise<true>((resolve) => {
          if (bounded) timer = setTimeout(() => resolve(true), this.shutdownTimeout);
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
    await this.container.runHook('onApplicationShutdown', signal, { reverse: true, isolate: true });
  }
}
