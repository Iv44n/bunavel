import type { Class } from '@bunavel/core';
import type { WorkflowSignal } from '../workflow-signal';
import type { Duration, ParentClosePolicy } from '../workflows.types';
import type { ScheduleOccurrence } from './schedule.interface';
import type { StepContext, StepOptions } from './step-options.interface';

/** A class decorated with `@Workflow`: `run()` is replayed from the top on every resume. */
export interface WorkflowRunner<I = any, O = any> {
  run(ctx: WorkflowContext, input: I): O | Promise<O>;
}

/** A workflow by class (typed) or by its registered name. */
export type WorkflowRef<I = any, O = any> = Class<WorkflowRunner<I, O>> | string;

export type InputOf<W> =
  W extends Class<infer R>
    ? R extends { run(ctx: WorkflowContext, input: infer I): unknown }
      ? I
      : unknown
    : unknown;

export type OutputOf<W> =
  W extends Class<infer R>
    ? R extends { run(...args: never[]): infer O }
      ? Awaited<O>
      : unknown
    : unknown;

/** A durable sleep's length, or the time it ends. */
export type SleepFor = Duration | { until: Date | number };

/** One condition of `ctx.waitForAny()`: from `ctx.signalWait()`, `ctx.timer()`, or a child handle. */
export interface WaitCondition<T> {
  readonly kind: 'signal' | 'timer' | 'child';
  /** @internal */
  readonly _value?: T;
}

export interface ChildWorkflowHandle<O = unknown> extends WaitCondition<O> {
  readonly kind: 'child';
  readonly id: string;
  /** Wait (durably) for the child; rejects with `ChildWorkflowFailedError` if it doesn't complete. */
  result(): Promise<O>;
}

export interface ChildWorkflowOptions {
  /** Default `<parent id>:<workflow>:<n>` (n counts this parent's children). */
  id?: string;
  /** Default `'cancel'`. */
  parentClose?: ParentClosePolicy;
  /** Default: the parent's priority. */
  priority?: number;
  timeout?: Duration | false;
  version?: number;
  concurrencyKey?: string;
  rateLimitKey?: string;
}

export interface WaitForSignalOptions<T> {
  /** The journal name. Default `signal:<name>` (`#2`, `#3`... when waited on again). */
  name?: string;
  /** Take a signal sent to this key (`client.signal({ key }, ...)`) instead of to the instance. */
  key?: string;
  /** Give up after this long: resolves `null`. */
  timeout?: Duration;
  /** Take only payloads this returns true for (must be pure: it runs again on replay). */
  match?: (payload: T) => boolean;
}

type ValueOf<C> = C extends WaitCondition<infer T> ? T : never;

/** What `waitForAny()` resolves: the condition that occurred first, and its value. */
export type WaitAnyResult<C extends Record<string, WaitCondition<unknown>>> = {
  [K in keyof C]: { key: K; value: ValueOf<C[K]> };
}[keyof C];

export interface WorkflowContext {
  readonly id: string;
  readonly workflow: string;
  readonly version: number;
  readonly parentId: string | undefined;
  /** The occurrence that started this instance, for scheduled ones. */
  readonly schedule: ScheduleOccurrence | undefined;
  /** Executions of this instance so far, this one included. */
  readonly execution: number;

  /**
   * Run `fn` once and journal its JSON result; on replay the result comes from the journal.
   * At least once: a crash before the result is journaled runs it again.
   */
  step<T>(
    name: string,
    fn: (step: StepContext) => T | Promise<T>,
    options?: StepOptions<Awaited<T>>,
  ): Promise<Awaited<T>>;

  /** A durable timer: the instance is unloaded until it ends, and survives restarts. */
  sleep(duration: SleepFor): Promise<void>;
  sleep(name: string, duration: SleepFor): Promise<void>;

  /** Wait (durably) for a signal; `null` when `timeout` passes first. Each signal is taken once. */
  waitForSignal<T>(
    signal: WorkflowSignal<T> | string,
    options?: WaitForSignalOptions<T>,
  ): Promise<T | null>;

  /** A signal condition for `waitForAny()`. */
  signalWait<T>(
    signal: WorkflowSignal<T> | string,
    options?: Pick<WaitForSignalOptions<T>, 'key' | 'match'>,
  ): WaitCondition<T>;

  /** A timer condition for `waitForAny()`, counted from when the wait began. */
  timer(duration: SleepFor): WaitCondition<null>;

  /** The first of several conditions to occur, journaled once (replays resolve the same way). */
  waitForAny<C extends Record<string, WaitCondition<unknown>>>(
    name: string,
    conditions: C,
  ): Promise<WaitAnyResult<C>>;

  /** Start a child workflow and wait for its result. */
  executeChild<W extends WorkflowRef>(
    workflow: W,
    input: InputOf<W>,
    options?: ChildWorkflowOptions,
  ): Promise<OutputOf<W>>;

  /** Start a child workflow; its handle's `result()` waits for it (or use it in `waitForAny`). */
  startChild<W extends WorkflowRef>(
    workflow: W,
    input: InputOf<W>,
    options?: ChildWorkflowOptions,
  ): Promise<ChildWorkflowHandle<OutputOf<W>>>;

  /** The point of no return: a failure or cancel after it undoes nothing before it. */
  commit(name: string): Promise<void>;

  /** Fail the instance now (after its compensations). */
  fail(message: string, options?: { cause?: unknown }): never;

  /** A custom status (JSON, at most 16 KiB), saved with the instance's next write. */
  setStatus(value: unknown): void;

  /**
   * The current time, journaled so a replay gets the same. Unnamed calls are told apart by
   * their order in the run: in concurrent branches, name them (`now('shipped')`), or a replay
   * may hand a branch another call's time.
   */
  now(name?: string): Date;
  /** A random number in [0, 1), the same on every replay (calls taken in the same order). */
  random(): number;
  /** A UUID (v7 layout, timestamped with the instance's creation; replay-stable like `random()`). */
  uuid(): string;
}
