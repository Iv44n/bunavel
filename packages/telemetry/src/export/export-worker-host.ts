import type {
  ExportWorkerMessage,
  ExportWorkerReply,
  ExportWorkerRequest,
} from '../interfaces/export-worker.interface';
import type { ExportResult } from '../interfaces/span-exporter.interface';

type Settle = (result: ExportResult) => void;

function fromReply(reply: ExportWorkerReply): ExportResult {
  if (reply.ok) return { ok: true };

  return {
    ok: false,
    retryable: reply.retryable,
    retryAfterMs: reply.retryAfterMs,
    error: new Error(reply.error ?? 'OTLP export failed'),
  };
}

const ENTRY = new URL('./export-worker.ts', import.meta.url).href;

/** After a worker crashes, the main thread sends for this long, doubling up to the cap. */
const RESTART_BACKOFF = { initialMs: 1000, maxMs: 60_000 };

/** The worker was lost with this export in flight: the request may never have gone out. */
export class WorkerLostError extends Error {}

/**
 * The export worker, shared by every exporter of the process that asks for one: started on
 * the first export, terminated when the last of them shuts down, started again when needed.
 * It is unref'd while idle (it never keeps the process alive) and ref'd while an export is in
 * flight, so a process closing down still waits for the export it is flushing.
 */
export class ExportWorkerHost {
  private worker: Worker | undefined;
  private readonly pending = new Map<number, Settle>();
  private users = 0;
  private nextId = 1;
  /** Workers started so far. */
  starts = 0;
  /**
   * Why the worker can't run (its file left out of a bundle or a compiled executable, say):
   * set when it fails before it reports ready. Exporters then send from the main thread.
   */
  unavailable: string | undefined;
  /** Crashes after ready since the last export that came back, and when to start again. */
  private crashes = 0;
  private restartAt = 0;

  constructor(
    private readonly entry = ENTRY,
    private readonly create: (entry: string) => Worker = (url) => new Worker(url, { ref: false }),
  ) {}

  /**
   * Whether exports should go to the worker now: not when it can't load (for good), nor for a
   * while after it crashed (1 s, doubling to 60 s while it keeps crashing).
   */
  get usable(): boolean {
    return (
      this.unavailable === undefined && (this.worker !== undefined || Date.now() >= this.restartAt)
    );
  }

  /** Whether the worker thread is running. */
  get running(): boolean {
    return this.worker !== undefined;
  }

  acquire(): void {
    this.users++;
  }

  /**
   * The last user out terminates the worker, once the exports in flight (another user's, on
   * an exporter shared by two apps) have settled.
   */
  release(): void {
    if (this.users === 0 || --this.users > 0) return;

    if (this.pending.size === 0) this.stop();
  }

  private stop(): void {
    const worker = this.worker;

    this.worker = undefined;
    void worker?.terminate();
  }

  /**
   * Has the worker encode and POST one export (`text`, from serializeJob()). When `signal`
   * aborts, it resolves at once (not retryable) and the worker abandons the request. A worker
   * that can't start resolves it retryable, with `unavailable` set.
   */
  export(text: string, revive: boolean, signal: AbortSignal): Promise<ExportResult> {
    if (signal.aborted)
      return Promise.resolve({ ok: false, retryable: false, error: signal.reason });

    const worker = this.spawn();

    if (!worker)
      return Promise.resolve({
        ok: false,
        retryable: true,
        error: new WorkerLostError(this.unavailable),
      });

    const id = this.nextId++;

    return new Promise<ExportResult>((resolve) => {
      const onAbort = (): void => {
        if (!this.settle(id)) return;

        this.post(worker, { type: 'abort', id });
        resolve({ ok: false, retryable: false, error: signal.reason });
      };

      this.pending.set(id, (result) => {
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      });
      signal.addEventListener('abort', onAbort, { once: true });
      worker.ref();

      // Not handed over: the exporter sends it from the main thread.
      if (!this.post(worker, { type: 'export', id, text, revive }))
        this.settle(id)?.({
          ok: false,
          retryable: true,
          error: new WorkerLostError('posting to the OTLP export worker failed'),
        });
    });
  }

  /** Takes `id` off the pending list (unref'ing an idle worker); its callback, if it was on it. */
  private settle(id: number): Settle | undefined {
    const done = this.pending.get(id);

    if (!done) return undefined;

    this.pending.delete(id);

    if (this.pending.size === 0) {
      // Released while this export was in flight: stop now it's settled.
      if (this.users === 0) this.stop();
      else this.worker?.unref();
    }

    return done;
  }

  private post(worker: Worker, message: ExportWorkerRequest): boolean {
    try {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a Worker, not a window
      worker.postMessage(message);

      return true;
    } catch {
      return false;
    }
  }

  private spawn(): Worker | undefined {
    if (this.worker) return this.worker;

    let worker: Worker;

    try {
      worker = this.create(this.entry);
    } catch (error) {
      this.unavailable = `OTLP export worker failed: ${error instanceof Error ? error.message : String(error)}`;

      return undefined;
    }

    let ready = false;

    this.starts++;

    // The worker died. Before it reported ready, it can't load here (a bundle without its
    // file): the main thread sends from now on. After, it crashed: a new one is started on
    // a later export, after a backoff. What it had fails with WorkerLostError either way.
    const lost = (message: string): void => {
      if (this.worker !== worker) return;

      if (!ready) this.unavailable = message;
      else {
        this.restartAt =
          Date.now() +
          Math.min(RESTART_BACKOFF.initialMs * 2 ** this.crashes, RESTART_BACKOFF.maxMs);
        this.crashes++;
      }

      this.worker = undefined;
      this.failAll(message);
      void worker.terminate();
    };

    worker.addEventListener('message', (event: MessageEvent<ExportWorkerMessage>) => {
      const message = event.data;

      if (message.type === 'ready') ready = true;
      else {
        this.crashes = 0;
        this.settle(message.id)?.(fromReply(message));
      }
    });
    worker.addEventListener('error', (event) => {
      lost(`OTLP export worker failed: ${event.message}`);
    });
    worker.addEventListener('close', () => lost('OTLP export worker exited'));
    this.worker = worker;

    return worker;
  }

  private failAll(message: string): void {
    const pending = [...this.pending.values()];

    this.pending.clear();

    for (const done of pending)
      done({ ok: false, retryable: true, error: new WorkerLostError(message) });
  }
}

/** The process's export worker. */
export const exportWorkerHost = new ExportWorkerHost();
