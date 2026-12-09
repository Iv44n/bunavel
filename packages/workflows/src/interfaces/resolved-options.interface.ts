import type { BackoffFn } from '../utils/backoff';
import type { WorkflowClock } from './clock.interface';
import type { WorkflowEvent, WorkflowInstrumentation } from './events.interface';
import type { SqlWorkflowStoreOptions } from './module-options.interface';
import type { WorkflowLogger } from './workflow-logger.interface';

/** @internal A retry policy with defaults applied. */
export interface ResolvedRetry {
  readonly attempts: number;
  readonly backoff: BackoffFn;
  readonly retryIf: ((error: unknown, attempt: number) => boolean) | undefined;
}

/** @internal The options with defaults applied and durations in ms. */
export interface ResolvedWorkflowsOptions {
  readonly store: SqlWorkflowStoreOptions | 'memory';
  readonly worker: {
    readonly enabled: boolean;
    readonly concurrency: number;
    readonly leaseDuration: number;
    readonly pollInterval: number;
    readonly shutdownTimeout: number;
    readonly listen: boolean;
  };
  readonly retry: ResolvedRetry;
  readonly clock: WorkflowClock;
  readonly logger: WorkflowLogger;
  readonly onEvent: ((event: WorkflowEvent) => void) | undefined;
  readonly instrumentation: WorkflowInstrumentation | undefined;
}
