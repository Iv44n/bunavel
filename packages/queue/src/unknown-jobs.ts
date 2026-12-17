import type { Job, Queue } from 'bullmq';
import { DelayedError, UnrecoverableError } from './utils/peers';
import type { QueueHost } from './interfaces/queue-host.interface';
import type { ResolvedQueueConfig } from './interfaces/resolved-queue-config.interface';
import { MAX_DEFER_MS, PUT_BACK_END, PUT_BACK_MARK } from './queue.constants';
import { formatMs } from './utils/format-ms.util';
import { putBackSchedule } from './utils/put-back-schedule.util';

/**
 * A job this process can't run (unknown name, or a scheduler tick for a method it lacks)
 * goes back to the queue, delayed, so a worker that can run it takes it: during a deploy
 * old and new instances share queues. Put-backs don't count as attempts. The window runs
 * from the first put-back, recorded in the job's log, for `unknownJobs.maxWait`; delays
 * double from `unknownJobs.delay` up to 30 s. Then the job fails with `reason`. The log
 * records that the window closed when the job fails or reaches a handler, so a later
 * put-back (after `job.retry()`, or a retryable failure) starts a new one. On a backend
 * that can't store job logs, the bound is a put-back count instead (`deferByCount`).
 */
export async function deferUnknown(
  host: QueueHost,
  job: Job,
  token: string | undefined,
  queue: Queue,
  config: ResolvedQueueConfig,
  reason: string,
): Promise<never> {
  const { maxWait, delay } = config.unknownJobs;

  if (token === undefined || maxWait <= 0) throw new UnrecoverableError(reason);

  const now = Date.now();
  let start = await putBackSince(queue, job);

  if (start === null) return deferByCount(host, job, token, config, reason);

  if (start === undefined) {
    // No window open: start one now, and check the backend keeps the marker.
    const marked = await job.log(`${PUT_BACK_MARK}${now}: ${reason}`).then(
      () => true,
      () => false,
    );

    if (!marked || (await putBackSince(queue, job)) == null)
      return deferByCount(host, job, token, config, reason);

    start = now;
    host
      .logger(config)
      .warn(`${reason}; putting it back for another worker (for up to ${formatMs(maxWait)})`);
  }

  const waited = now - start;

  if (waited >= maxWait) {
    await job.log(PUT_BACK_END).catch(() => {});
    host.logger(config).warn(`${reason}; no worker ran it in ${formatMs(waited)}, failing it`);
    throw new UnrecoverableError(`${reason} (put back for ${formatMs(waited)}; no worker ran it)`);
  }

  // Doubles: each wait is about the time waited so far. Never past the window's end.
  const wait = Math.max(1, Math.min(Math.max(delay, waited), MAX_DEFER_MS, start + maxWait - now));

  await job.moveToDelayed(now + wait, token);
  throw new DelayedError();
}

/**
 * deferUnknown() on a backend that can't store job logs: no window start to read back, so
 * the bound is a put-back count from the attempt counters (each start that didn't end in a
 * failed attempt was a put-back or a stall), up to the put-backs the delay schedule fits
 * in `maxWait`.
 */
async function deferByCount(
  host: QueueHost,
  job: Job,
  token: string,
  config: ResolvedQueueConfig,
  reason: string,
): Promise<never> {
  const { maxWait, delay } = config.unknownJobs;
  const putBacks = Math.max(0, job.attemptsStarted - job.attemptsMade - 1);
  const schedule = putBackSchedule(maxWait, delay, putBacks + 1);

  if (putBacks >= schedule.length) {
    host.logger(config).warn(`${reason}; no worker ran it, failing it`);
    throw new UnrecoverableError(`${reason} (put back ${putBacks} times; no worker ran it)`);
  }

  if (putBacks === 0)
    host
      .logger(config)
      .warn(`${reason}; putting it back for another worker (for up to ${formatMs(maxWait)})`);

  await job.moveToDelayed(Date.now() + schedule[putBacks]!, token);
  throw new DelayedError();
}

/**
 * When the job's current put-back window started, from its log: undefined if none is open
 * (including an empty log), null if the log can't be read.
 */
async function putBackSince(queue: Queue, job: Job): Promise<number | undefined | null> {
  let logs: string[];

  try {
    ({ logs } = await queue.getJobLogs(job.id!, 0, -1, true));
  } catch {
    return null;
  }

  let since: number | undefined;

  for (const line of logs) {
    if (line.startsWith(PUT_BACK_MARK))
      since ??= Number.parseInt(line.slice(PUT_BACK_MARK.length), 10);
    else if (line === PUT_BACK_END) since = undefined;
  }

  return since !== undefined && Number.isFinite(since) ? since : undefined;
}

/** Started before without a failed attempt for each start: put back (or stalled) before. */
function wasPutBack(job: Job): boolean {
  return job.attemptsStarted - 1 > job.attemptsMade;
}

/** A job that was put back has reached a handler: close its window. */
export async function endPutBack(job: Job): Promise<void> {
  if (wasPutBack(job)) await job.log(PUT_BACK_END).catch(() => {});
}
