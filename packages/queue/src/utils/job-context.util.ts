import type { Carrier, Instrumentation } from '@bunavel/core/internal';
import type { Job, JobsOptions, Queue } from 'bullmq';

type Opts = JobsOptions | undefined;

/**
 * The job options with the current trace context and request id in BullMQ's own
 * `telemetry.metadata` field (kept with the job; read back by the worker). Unchanged when
 * nothing observes, or when the caller set metadata itself.
 */
function withContext(instrumentation: Instrumentation | undefined, opts: Opts): Opts {
  if (!instrumentation?.active || opts?.telemetry?.metadata) return opts;

  const headers: Record<string, string> = {};

  instrumentation.inject((k, v) => void (headers[k] = v));

  for (const _ in headers)
    return { ...opts, telemetry: { ...opts?.telemetry, metadata: JSON.stringify(headers) } };

  return opts;
}

/**
 * Makes `queue.add()` and `queue.addBulk()` carry the caller's context to the worker (on
 * this Queue instance only; nothing global is patched).
 */
export function carryContext(queue: Queue, source: () => Instrumentation | undefined): void {
  const add = queue.add.bind(queue);
  const addBulk = queue.addBulk.bind(queue);

  queue.add = ((name: string, data: unknown, opts?: JobsOptions) =>
    add(name as never, data as never, withContext(source(), opts))) as Queue['add'];
  queue.addBulk = ((jobs: Array<{ name: string; data: unknown; opts?: JobsOptions }>) =>
    addBulk(
      jobs.map((j) => ({ ...j, opts: withContext(source(), j.opts) })) as never,
    )) as Queue['addBulk'];
}

/** The context a job was added with (see carryContext), as a carrier. */
export function jobCarrier(job: Job): Carrier | undefined {
  const metadata = job.opts?.telemetry?.metadata;

  if (typeof metadata !== 'string' || !metadata.startsWith('{')) return undefined;

  let parsed: unknown;

  try {
    parsed = JSON.parse(metadata);
  } catch {
    return undefined;
  }

  if (typeof parsed !== 'object' || parsed === null) return undefined;

  const record = parsed as Record<string, unknown>;

  return { get: (key) => (typeof record[key] === 'string' ? record[key] : undefined) };
}
