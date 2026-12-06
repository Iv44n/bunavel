import type { Job } from 'bullmq';
import type { InjectionToken } from '@bunavel/core';
import { REQUEST } from '@bunavel/core/internal';
import type { QueueLogger } from './interfaces/queue-logger.interface';

export const PROCESSOR = Symbol.for('bunavel:queue:processor');
export const PROCESS = Symbol.for('bunavel:queue:process');
export const WORKER_EVENTS = Symbol.for('bunavel:queue:worker-events');
export const EVENTS_LISTENER = Symbol.for('bunavel:queue:events-listener');
export const QUEUE_EVENTS = Symbol.for('bunavel:queue:queue-events');
export const SCHEDULED = Symbol.for('bunavel:queue:scheduled');

export const consoleLogger: QueueLogger = {
  warn: (m) => console.warn(`[bunavel:queue] ${m}`),
  error: (m, e) => console.error(`[bunavel:queue] ${m}`, e),
};

export const MAX_TIMER_MS = 2 ** 31 - 1;
/** How long a close or a result write may take before shutdown moves on. */
export const CLOSE_GRACE = 2000;
/** How long BullMQ may go without a running handler before shutdown assumes Redis is down. */
export const FINALIZE_GRACE = 2000;
export const POLL_MS = 100;
export const MAX_DEFER_MS = 30_000;
export const PUT_BACK_MARK = 'bunavel: put back since ';
export const PUT_BACK_END = 'bunavel: put-back window closed';

export const JOB_STATES = [
  'waiting',
  'active',
  'delayed',
  'prioritized',
  'waiting-children',
  'completed',
  'failed',
] as const;

/**
 * The current job inside a request-scoped (or transient) processor and its dependencies,
 * like Nest's `JOB_REF`. Each job gets its own scope, so `inject(JOB_REF)` works in any
 * provider built for it, and injecting it makes the provider request-scoped. It is the same
 * token as `REQUEST`, which is the job inside a job's scope.
 */
export const JOB_REF = REQUEST as InjectionToken<Job>;
