import { AsyncLocalStorage } from 'node:async_hooks';
import type { Worker } from 'node:worker_threads';
import type { InngestFunction } from 'inngest';
import type { ConnectHandlerOptions, ConnectionState, WorkerConnection } from 'inngest/connect';
import type { Inngest } from './client';

/**
 * The SDK's `connect()` options, without `apps` (the module passes its client and every
 * collected function), plus `shutdownTimeout` and `failOnError`.
 */
export interface InngestConnectOptions extends Omit<ConnectHandlerOptions, 'apps'> {
  /**
   * Max ms `app.close()` waits for in-flight steps to finish before shutdown goes on
   * without them. Default 30_000. A number >= 0; above 2^31-1 ms (`Infinity` included) it
   * waits as long as they take.
   */
  shutdownTimeout?: number;
  /**
   * Make bootstrap (`app.init()` / `app.listen()`) wait for the first connection and fail if
   * the SDK gives up (a missing signing key in cloud mode, a worker thread that can't start,
   * a gateway reply it can't read). Default `false`: bootstrap doesn't wait, and such an
   * error is logged and rejects `InngestRegistry.connected()`. The SDK retries network and
   * auth failures forever, so with `true` bootstrap waits as long as Inngest is unreachable.
   */
  failOnError?: boolean;
}

/** @internal What InngestRegistry keeps for a started connection. */
export interface ConnectHandle {
  readonly connection: WorkerConnection | undefined;
  readonly ready: Promise<WorkerConnection>;
  state(): `${ConnectionState}`;
  close(): Promise<void>;
}

/** setTimeout clamps delays above this (and Infinity) to ~1 ms. */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** Which connection's connect() a worker thread was started from (see `owned` below). */
const startedBy = new AsyncLocalStorage<symbol>();

/**
 * Open the SDK's outbound worker connection in the background. `connect()` resolves only
 * once a connection is active and retries network and auth failures forever, so awaiting
 * it would hang bootstrap for as long as Inngest is unreachable.
 * @internal
 */
export function startConnection(
  client: Inngest,
  functions: InngestFunction.Any[],
  options: InngestConnectOptions = {},
): ConnectHandle {
  const { shutdownTimeout = 30_000, failOnError: _failOnError, ...connectOptions } = options;
  if (typeof shutdownTimeout !== 'number' || !(shutdownTimeout >= 0))
    throw new TypeError(
      `InngestModule: connect.shutdownTimeout must be a number >= 0, got ${String(shutdownTimeout)}`,
    );
  const log = client.logger;
  const isolated = connectOptions.isolateExecution !== false;
  let connection: WorkerConnection | undefined;
  let failed = false;
  let closing: Promise<void> | undefined;

  // connect() hands back nothing to close until it is active. But the SDK closes its
  // connection (stops retrying, pauses, ends its worker thread) on any of
  // `handleShutdownSignals`, which it listens for with process.on(): one private event name
  // among them is a way to reach it before that.
  const closeEvent = `bunavel:inngest-connect-close:${crypto.randomUUID()}`;
  let settled = false;
  const stopSdk = () => {
    const emit = () => (process.emit as (event: string) => boolean)(closeEvent);
    if (process.listenerCount(closeEvent) > 0) return void emit();
    // The SDK starts listening once it has resolved the host name: wait for that.
    const wait = setInterval(() => {
      if (process.listenerCount(closeEvent) > 0) emit();
      else if (!settled) return;
      clearInterval(wait);
    }, 20);
  };

  // After a fatal error in its worker thread, the SDK's close() fails inside the worker,
  // which then never exits and keeps the process alive. The only handle on it is
  // `process.on('worker')`, which fires for every thread in the process, and a Worker doesn't
  // expose its script. So connect() runs in an async context of its own, and a thread counts
  // as this connection's only if it was started from that context (the event is emitted in
  // the context of the code that ran `new Worker()`), before connect() settled: nothing else
  // runs there then (no step is dispatched before the connection is active). Threads of the
  // app's own code, or of another connection, are never touched. On Bun the context doesn't
  // carry into a worker's 'message'/'exit' callbacks, so a thread the SDK respawns from its
  // 'exit' handler isn't counted. That is harmless: a worker that exits while connect() is
  // pending rejects it, and the close event (stopSdk) then puts the SDK in CLOSING, where it
  // respawns nothing.
  const self = Symbol(closeEvent);
  const owned = new Set<Worker>();
  let missingRunner = false;
  const onWorker = (worker: Worker) => {
    if (startedBy.getStore() !== self) return;
    owned.add(worker);
    worker.once?.('error', (error: unknown) => {
      // `bun build` inlined the SDK, so the runner file it starts the thread from is missing.
      if (/ModuleNotFound|Cannot find module/.test(String(error)) && /runner/.test(String(error)))
        missingRunner = true;
    });
  };
  if (isolated) process.on('worker', onWorker);

  log.info(
    { appId: client.id, functions: functions.length, instanceId: connectOptions.instanceId },
    'Inngest Connect: connecting',
  );
  // Loaded only in connect mode, so serve-mode apps never load the WebSocket worker code.
  const attempt = import('inngest/connect').then(({ connect }) =>
    startedBy.run(self, () =>
      connect({
        ...connectOptions,
        // app.close() (and enableShutdownHooks()) drain the connection; the SDK's own
        // SIGINT/SIGTERM handlers (its default) would close it behind the app's back.
        handleShutdownSignals: [...(connectOptions.handleShutdownSignals ?? []), closeEvent],
        apps: [{ client, functions }],
      }),
    ),
  );
  attempt.then(
    (conn) => {
      settled = true;
      process.off('worker', onWorker);
      owned.clear();
      connection = conn;
      if (!closing)
        log.info({ connectionId: conn.connectionId }, 'Inngest Connect: connection active');
    },
    (error: unknown) => {
      settled = true;
      failed = true;
      process.off('worker', onWorker);
      if (isolated) {
        // In worker-thread mode the SDK would keep respawning the worker: stop it, then end
        // the threads it started. (In the same thread its loop has already ended, and closing
        // it again would reject unhandled.)
        stopSdk();
        for (const worker of owned) void Promise.resolve(worker.terminate()).catch(() => {});
        owned.clear();
      }
      if (closing) {
        log.debug({ err: error }, 'Inngest Connect: stopped before it was active');
        return;
      }
      const hint = missingRunner
        ? " (bundled or compiled? The SDK can't find its worker thread's runner file: set connect.isolateExecution: false, INNGEST_CONNECT_ISOLATE_EXECUTION=0, or keep `inngest` external)"
        : '';
      log.error({ err: error }, `Inngest Connect: failed to connect${hint}`);
    },
  );

  let rejectReady!: (error: Error) => void;
  const ready = new Promise<WorkerConnection>((resolve, reject) => {
    rejectReady = reject;
    attempt.then(resolve, (error: unknown) =>
      reject(error instanceof Error ? error : new Error(String(error))),
    );
  });
  // Reported through the logger and connected(): never an unhandled rejection.
  ready.catch(() => {});

  const drain = async (conn: WorkerConnection): Promise<void> => {
    // No in-flight count here: with isolateExecution (the default) the SDK's debug state is a
    // cached snapshot. The SDK logs the real count itself.
    const bounded = shutdownTimeout <= MAX_TIMER_MS;
    log.info(
      { timeoutMs: bounded ? shutdownTimeout : null },
      'Inngest Connect: closing, waiting for in-flight steps',
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<true>((resolve) => {
      if (bounded) timer = setTimeout(() => resolve(true), shutdownTimeout);
    });
    try {
      const forced = await Promise.race([conn.close().then(() => false), timedOut]);
      if (forced)
        log.warn(
          `Inngest Connect: steps still running after ${shutdownTimeout} ms; shutting down without them`,
        );
      else log.info('Inngest Connect: closed');
    } catch (error) {
      log.error({ err: error }, 'Inngest Connect: error while closing');
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    get connection() {
      return connection;
    },
    ready,
    state() {
      if (connection) return connection.state;
      return failed || closing ? 'CLOSED' : 'CONNECTING';
    },
    close() {
      return (closing ??= (async () => {
        if (connection) return drain(connection);
        rejectReady(new Error('The app closed before Inngest Connect was active'));
        if (failed) return;
        // Stops the SDK's retries; a connection that comes up meanwhile is paused at once
        // (WORKER_PAUSE instead of WORKER_READY), so nothing is dispatched to it.
        log.warn('Inngest Connect: closing before the connection was active');
        stopSdk();
      })());
    },
  };
}
