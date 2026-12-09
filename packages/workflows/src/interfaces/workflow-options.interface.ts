import type { Duration } from '../workflows.types';
import type { WorkflowRetryOptions } from './step-options.interface';
import type { WorkflowScheduleOptions } from './schedule.interface';

export interface WorkflowConcurrencyOptions<I = unknown> {
  /** Executions of this workflow (per key) running at once, across every worker. */
  limit: number;
  /** Group instances: a limit per key. Default: one group. `start({ concurrencyKey })` wins. */
  key?: (input: I) => string;
}

export interface WorkflowRateLimitOptions<I = unknown> {
  /** Executions per window (each resumption counts). */
  max: number;
  /** Window length. */
  duration: Duration;
  /** A window per key. Default: one. `start({ rateLimitKey })` wins. */
  key?: (input: I) => string;
}

export interface WorkflowOptions<I = unknown> {
  /**
   * Side-by-side versions: register the old class with its version while instances of it
   * finish. A worker claims only versions it has. Default 1.
   */
  version?: number;
  /** Run deadline from the start; past it the instance fails with `WorkflowTimeoutError`. */
  timeout?: Duration;
  concurrency?: WorkflowConcurrencyOptions<I>;
  rateLimit?: WorkflowRateLimitOptions<I>;
  /** Default step retries for this workflow's steps (each step can override). */
  retry?: WorkflowRetryOptions | number | false;
  /** Default priority of its instances (1 is first; unset runs before any set). */
  priority?: number;
  /** Schedules declared in code: kept in the store while a process declares them. */
  schedules?: Array<WorkflowScheduleOptions<I> & { id: string }>;
}
