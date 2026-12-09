import type { Duration } from '../workflows.types';

export interface WorkflowBackoffOptions {
  /** First retry delay. Default `'1s'`. */
  delay?: Duration;
  /** Multiplier per attempt. Default 2. */
  factor?: number;
  /** Cap. Default `'5m'`. */
  maxDelay?: Duration;
  /** Default `'equal'` (half fixed, half random); `'full'` is 0..delay; `'none'` is exact. */
  jitter?: 'equal' | 'full' | 'none';
}

export interface WorkflowRetryOptions {
  /** Attempts, the first included. Default 3. */
  attempts?: number;
  /** Delay before each retry: options, or a function of the attempt that failed and its error. */
  backoff?: WorkflowBackoffOptions | ((attempt: number, error: unknown) => Duration);
  /** Return false to give up now (like `NonRetryableStepError`). */
  retryIf?: (error: unknown, attempt: number) => boolean;
}

/** What a step function gets. */
export interface StepContext<P = unknown> {
  /**
   * `<instance id>:<step name>`: the same on every attempt and every replay. Pass it to the
   * system the step calls (an `Idempotency-Key` header) for exactly-once effects.
   */
  readonly idempotencyKey: string;
  /**
   * Aborts when the attempt times out, its heartbeat lapses, the instance is cancelled or
   * terminated, the lease is lost, or the app shuts down. It is the step's call signal too:
   * `callSignal()` in services the step calls returns it.
   */
  readonly signal: AbortSignal;
  /** 1 on the first attempt. */
  readonly attempt: number;
  /** The last `heartbeat()` value of an earlier attempt, if any (resume from it). */
  readonly progress: P | undefined;
  /** Checkpoint progress (JSON) and reset `heartbeatTimeout`. A retry gets it as `progress`. */
  heartbeat(progress?: P): Promise<void>;
}

/** What a compensation gets. */
export interface CompensationContext {
  /** `<instance id>:compensate:<step name>`. */
  readonly idempotencyKey: string;
  readonly signal: AbortSignal;
  readonly attempt: number;
}

export interface StepOptions<T = unknown> {
  /** Retries: options, a number of attempts, or `false` for one attempt. Default: the module's. */
  retry?: WorkflowRetryOptions | number | false;
  /**
   * Undo this step if the workflow later fails or is cancelled (before a `commit()`).
   * Compensations run in reverse order, each journaled and retried like a step.
   */
  compensate?: (result: T, ctx: CompensationContext) => unknown;
  /** Max time for one attempt; past it the attempt fails with `StepTimeoutError`. */
  timeout?: Duration;
  /** Fail an attempt that goes this long without `heartbeat()` (`StepHeartbeatTimeoutError`). */
  heartbeatTimeout?: Duration;
}
