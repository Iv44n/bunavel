import { runOutsideCall } from '@bunavel/core/internal';
import { HealthCheckError } from '../errors/health-check.error';
import type { HealthData } from '../health.types';
import type { HealthIndicator, IndicatorOptions } from '../interfaces/indicator.interface';
import { defineIndicator, required } from '../utils/define-indicator';
import { loadQueue, type QueueLike, type QueueRegistryLike } from '../utils/peers';
import { reason } from '../utils/redact';

export interface QueueCheckOptions extends IndicatorOptions {
  /** Queues to check. Default: every queue QueueModule created. */
  queues?: string[];
  /**
   * Also require the queues' `@Processor` workers to be running and connected. Default true.
   * Set false for a producer-only process (an API that adds jobs another service runs).
   */
  workers?: boolean;
}

type QueueState = { status: 'up' | 'down'; paused?: boolean; message?: string };

/**
 * Every QueueModule queue answers Redis (a read of its meta key over its own connection),
 * and, with `workers` (default), every worker for those queues is paused (`worker.pause()`,
 * reported up with `paused: true`) or running, not closing, with its connection answering.
 * Down when any part is; `queues` and `workers` in the data say which. Each part has 80% of
 * the timeout, so the parts that answered are still reported when another hangs. No
 * registered queue means up. Default name: `queue`.
 */
export function queueCheck(options: QueueCheckOptions = {}): HealthIndicator {
  const { queues: names, workers = true } = options;
  // This indicator settles before a hung part does (to report the others), so each part is
  // single-flighted here: a part still pending from an earlier check is joined, not re-sent.
  const flight = singleFlight<QueueState>();

  return defineIndicator('queueCheck()', 'queue', options, async (ctx) => {
    const { QueueRegistry } = await loadQueue();
    const registry = required(ctx.resolve(QueueRegistry), 'QueueModule');
    const queues = pickQueues(registry, names);
    // Leaves the last 20% of the timeout to report the parts that answered.
    const inner = Math.max(1, Math.floor(ctx.timeout * 0.8));
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(inner)]);

    const part = async (key: string, work: () => Promise<QueueState>): Promise<QueueState> => {
      try {
        return await abortable(flight(key, work), signal);
      } catch (error) {
        const message =
          signal.aborted && error === signal.reason ? `timed out after ${inner}ms` : reason(error);

        return { status: 'down', message };
      }
    };

    const queueStates: Record<string, QueueState> = {};
    const workerStates: Record<string, QueueState> = {};

    await Promise.all([
      ...queues.map(async (queue) => {
        queueStates[queue.name] = await part(`queue:${queue.name}`, async () => ({
          status: 'up',
          paused: await queue.isPaused(),
        }));
      }),
      ...(workers ? queues : []).map(async (queue) => {
        const worker = registry.getWorker(queue.name);

        if (!worker) return;

        workerStates[queue.name] = await part(`worker:${queue.name}`, async () => {
          if (worker.isPaused()) return { status: 'up', paused: true };

          if (!worker.isRunning() || worker.closing)
            return { status: 'down', message: 'not running' };

          await worker.getBackend().hasQueueMetaField('paused');

          return { status: 'up', paused: false };
        });
      }),
    ]);
    const data: HealthData = workers
      ? { queues: queueStates, workers: workerStates }
      : { queues: queueStates };
    const down = [...Object.values(queueStates), ...Object.values(workerStates)].filter(
      (s) => s.status === 'down',
    ).length;

    if (down > 0) throw new HealthCheckError(`${down} queue component(s) down`, data);

    return data;
  });
}

/** Per-key single flight: a call while the key's work is pending joins it. */
function singleFlight<T>(): (key: string, work: () => Promise<T>) => Promise<T> {
  const pending = new Map<string, Promise<T>>();

  return (key, work) => {
    let current = pending.get(key);

    if (!current) {
      // Shared by every caller: outside the first caller's call (see run-check).
      const started = (current = runOutsideCall(work));

      pending.set(key, started);

      const clear = () => {
        if (pending.get(key) === started) pending.delete(key);
      };

      started.then(clear, clear);
    }

    return current;
  };
}

/**
 * Rejects when the signal aborts. The work itself goes on until the server answers or the
 * connection drops, so only use it where the work is single-flighted.
 */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason);
    };

    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function pickQueues(registry: QueueRegistryLike, names: string[] | undefined): QueueLike[] {
  if (!names) return registry.queues();

  return names.map((name) => {
    const queue = registry.getQueue(name);

    if (!queue) throw new Error(`queue "${name}" is not registered`);

    return queue;
  });
}
