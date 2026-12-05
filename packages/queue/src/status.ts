import type { Queue } from 'bullmq';
import { inject } from '@bunavel/core';
import { QueueRegistry } from './registry';

export const JOB_STATES = [
  'waiting',
  'active',
  'delayed',
  'prioritized',
  'waiting-children',
  'completed',
  'failed',
] as const;
export type JobState = (typeof JOB_STATES)[number];

export interface FailedJobSummary {
  id: string | undefined;
  name: string;
  failedReason: string;
  attemptsMade: number;
  /** When the job was created (ms since epoch). */
  timestamp: number;
  finishedOn: number | undefined;
}

export interface QueueSummary {
  name: string;
  prefix: string;
  paused: boolean;
  counts: Record<JobState, number>;
  /** Most recent failures first. Job data is left out: it may hold personal data. */
  failed: FailedJobSummary[];
}

/**
 * Job counts per state and recent failures for every queue QueueModule created. Mount
 * `fetch` behind your own auth (mounts skip guards; path middleware still runs):
 *
 *   app.mount('/admin/queues', app.get(QueueStatus).fetch);
 *
 * `GET` answers `{ queues: QueueSummary[] }`. Query: `?queue=audio,email` to pick queues
 * (404 if one doesn't exist), `?failed=20` for more recent failures (default 10, max 100,
 * 0 for none).
 */
export class QueueStatus {
  private readonly registry = inject(QueueRegistry);

  /** Summaries of the given queues (default: all). Unknown names are skipped. */
  async summary(options: { queues?: string[]; failed?: number } = {}): Promise<QueueSummary[]> {
    const failed = options.failed ?? 10;
    const all = this.registry.queues();
    const picked = options.queues ? all.filter((q) => options.queues!.includes(q.name)) : all;
    return Promise.all(picked.map((q) => summarize(q, failed)));
  }

  /** A fetch handler for `app.mount()`. Bound, so it can be passed around as is. */
  readonly fetch = async (req: Request): Promise<Response> => {
    if (req.method !== 'GET' && req.method !== 'HEAD')
      return Response.json(
        { error: 'Method Not Allowed' },
        { status: 405, headers: { allow: 'GET, HEAD' } },
      );
    const url = new URL(req.url);
    const failedParam = url.searchParams.get('failed');
    const failed = failedParam === null ? 10 : Number(failedParam);
    if (!Number.isInteger(failed) || failed < 0 || failed > 100)
      return Response.json({ error: 'failed must be an integer from 0 to 100' }, { status: 400 });
    const queueParam = url.searchParams.get('queue');
    const names = queueParam
      ?.split(',')
      .map((n) => n.trim())
      .filter(Boolean);
    if (names) {
      const known = new Set(this.registry.queues().map((q) => q.name));
      const missing = names.filter((n) => !known.has(n));
      if (missing.length > 0)
        return Response.json({ error: `Unknown queue: ${missing.join(', ')}` }, { status: 404 });
    }
    const queues = await this.summary({ queues: names, failed });
    return Response.json({ queues }, { headers: { 'cache-control': 'no-store' } });
  };
}

async function summarize(queue: Queue, failed: number): Promise<QueueSummary> {
  const [counts, paused, jobs] = await Promise.all([
    queue.getJobCounts(...JOB_STATES),
    queue.isPaused(),
    failed > 0 ? queue.getFailed(0, failed - 1) : Promise.resolve([]),
  ]);
  const full = Object.fromEntries(JOB_STATES.map((s) => [s, counts[s] ?? 0])) as Record<
    JobState,
    number
  >;
  return {
    name: queue.name,
    prefix: queue.opts.prefix ?? 'bull',
    paused,
    counts: full,
    failed: jobs
      .filter((j) => j !== undefined && j !== null)
      .map((j) => ({
        id: j.id,
        name: j.name,
        failedReason: j.failedReason,
        attemptsMade: j.attemptsMade,
        timestamp: j.timestamp,
        finishedOn: j.finishedOn,
      })),
  };
}
