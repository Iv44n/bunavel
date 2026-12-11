import type { QueueHost } from './interfaces/queue-host.interface';
import type { RunningWorker } from './interfaces/queue-runtime.interface';
import { CLOSE_GRACE, FINALIZE_GRACE, POLL_MS } from './queue.constants';
import { within } from './utils/within.util';

export async function drain(host: QueueHost): Promise<void> {
  const state = host.state;

  await state.registering?.catch(() => {});
  await Promise.all([...state.workers.values()].map((w) => closeWorker(host, w)));
  await Promise.all(
    state.listeners.map(async ({ component, disconnect }) => {
      await within(component.close(), CLOSE_GRACE);
      disconnect();
    }),
  );
}

/**
 * Stop taking jobs and let the jobs in progress finish (up to `shutdownTimeout`), then
 * close. BullMQ's graceful close waits for every job it fetched, including one whose
 * handler hasn't started yet, and never reopens a connection. If nothing is running and
 * it still hasn't finished after a short grace period, Redis is unreachable, so the
 * connections are dropped instead of waiting out `shutdownTimeout`.
 */
async function closeWorker(
  host: QueueHost,
  { component: worker, disconnect, config, inflight }: RunningWorker,
) {
  const timeout = config.shutdownTimeout;
  const deadline = Date.now() + timeout;
  let closed = false;
  const closing = worker.close().then(
    () => void (closed = true),
    (error: unknown) => {
      closed = true;
      host.logger(config).error(`closing worker for "${worker.name}" failed`, error);
    },
  );
  let idleSince: number | undefined;

  // oxlint-disable-next-line eslint/no-unmodified-loop-condition -- set when close() settles
  while (!closed) {
    const left = deadline - Date.now();

    if (left <= 0) break;

    if (inflight.size > 0) {
      idleSince = undefined;
      await Promise.race([closing, within(Promise.allSettled(inflight), left)]);
      continue;
    }

    // Nothing running: BullMQ is fetching, starting a job or recording a result.
    idleSince ??= Date.now();

    if (Date.now() - idleSince >= FINALIZE_GRACE) break;

    await within(closing, Math.min(POLL_MS, left));
  }

  disconnect();

  if (closed) return;

  const cut = inflight.size;

  if (cut > 0) {
    host
      .logger(config)
      .warn(
        `worker for "${worker.name}" still had ${cut} active job(s) after ${timeout}ms; closing anyway. ` +
          'They stay active until another worker finds them stalled and retries them',
      );
    // A cut handler that finishes lets BullMQ carry on closing; drop the connections
    // again then, so nothing it touches stays open. No timer: it doesn't hold the process.
    void Promise.allSettled(inflight).then(disconnect);
  } else {
    host
      .logger(config)
      .warn(
        `worker for "${worker.name}" did not finish closing (Redis unreachable?); dropping its connections`,
      );
  }
}
