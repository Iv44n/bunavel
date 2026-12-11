import { WorkflowFailure } from '../errors';
import type { ScheduleOccurrence } from '../interfaces/schedule.interface';
import type { StepContext, StepOptions } from '../interfaces/step-options.interface';
import type {
  ChildWorkflowHandle,
  ChildWorkflowOptions,
  InputOf,
  OutputOf,
  SleepFor,
  WaitAnyResult,
  WaitCondition,
  WaitForSignalOptions,
  WorkflowContext,
  WorkflowRef,
} from '../interfaces/workflow-context.interface';
import { checkId } from '../utils/identifiers';
import { toJson } from '../utils/json';
import type { WorkflowSignal } from '../workflow-signal';
import { MAX_CUSTOM_STATUS_BYTES, MAX_STEP_NAME_LENGTH } from '../workflows.constants';
import { childResultOp, commitOp, startChildOp } from './child-ops';
import { ReplayRandom } from './determinism';
import type { ExecutionState } from './execution-state';
import { stepOp } from './step-op';
import {
  signalCondition,
  sleepOp,
  waitForAnyOp,
  waitForSignalOp,
  type TimerCondition,
} from './wait-ops';

/** @internal The `ctx` a workflow's `run()` gets: a thin face over the execution's state. */
export class WorkflowContextImpl implements WorkflowContext {
  readonly id: string;
  readonly workflow: string;
  readonly version: number;
  readonly parentId: string | undefined;
  readonly schedule: ScheduleOccurrence | undefined;
  readonly execution: number;
  private readonly rng: ReplayRandom;

  constructor(private readonly s: ExecutionState) {
    const r = s.record;

    this.id = r.id;
    this.workflow = r.name;
    this.version = r.version;
    this.parentId = r.parentId;
    this.execution = r.executions;
    this.schedule =
      r.scheduleId !== undefined && r.occurrenceAt !== undefined
        ? Object.freeze({ scheduleId: r.scheduleId, id: r.id, at: new Date(r.occurrenceAt) })
        : undefined;
    this.rng = new ReplayRandom(r.id);
  }

  step<T>(
    name: string,
    fn: (step: StepContext) => T | Promise<T>,
    options?: StepOptions<Awaited<T>>,
  ) {
    return stepOp(this.s, name, fn, options);
  }

  sleep(a: string | SleepFor, b?: SleepFor): Promise<void> {
    if (typeof a === 'string' && b !== undefined) return sleepOp(this.s, a, b);

    // A duration is part of the name, so unnamed sleeps in concurrent branches can't swap. An
    // `until` is counted instead (`sleep:until`, `sleep:until#2`): its time may differ on a
    // replay unless it comes from ctx.now(); name such sleeps in concurrent branches.
    const d = a as SleepFor;
    const until = typeof d === 'object' && d !== null && 'until' in d;

    return sleepOp(this.s, this.s.autoName(until ? 'sleep:until' : `sleep:${String(d)}`), d);
  }

  waitForSignal<T>(
    signal: WorkflowSignal<T> | string,
    options?: WaitForSignalOptions<T>,
  ): Promise<T | null> {
    return waitForSignalOp(this.s, signal, options);
  }

  signalWait<T>(
    signal: WorkflowSignal<T> | string,
    options?: Pick<WaitForSignalOptions<T>, 'key' | 'match'>,
  ): WaitCondition<T> {
    return signalCondition(signal as WorkflowSignal<unknown>, options as never) as WaitCondition<T>;
  }

  timer(duration: SleepFor): WaitCondition<null> {
    const condition: TimerCondition = { kind: 'timer', duration };

    return condition;
  }

  waitForAny<C extends Record<string, WaitCondition<unknown>>>(
    name: string,
    conditions: C,
  ): Promise<WaitAnyResult<C>> {
    return waitForAnyOp(this.s, name, conditions) as Promise<WaitAnyResult<C>>;
  }

  async executeChild<W extends WorkflowRef>(
    workflow: W,
    input: InputOf<W>,
    options?: ChildWorkflowOptions,
  ): Promise<OutputOf<W>> {
    const handle = await this.startChild(workflow, input, options);

    return handle.result();
  }

  startChild<W extends WorkflowRef>(
    workflow: W,
    input: InputOf<W>,
    options?: ChildWorkflowOptions,
  ): Promise<ChildWorkflowHandle<OutputOf<W>>> {
    return startChildOp<OutputOf<W>>(this.s, workflow, input, options);
  }

  /** @internal */
  childResult<O>(id: string): Promise<O> {
    return childResultOp<O>(this.s, id);
  }

  commit(name: string): Promise<void> {
    return commitOp(this.s, name);
  }

  fail(message: string, options?: { cause?: unknown }): never {
    throw new WorkflowFailure(message, options);
  }

  setStatus(value: unknown): void {
    this.s.guard('setStatus');
    const json = toJson(value, 'ctx.setStatus() value');

    if (json !== null && Buffer.byteLength(json) > MAX_CUSTOM_STATUS_BYTES)
      throw new RangeError(
        `ctx.setStatus(): the value is over ${MAX_CUSTOM_STATUS_BYTES} bytes as JSON`,
      );

    const before = toJson(
      this.s.customStatus ? this.s.customStatus.value : this.s.record.customStatus,
      'status',
    );

    this.s.customStatus = { value: json === null ? undefined : JSON.parse(json) };

    if (json !== before)
      this.s.host.events.emit({
        type: 'custom-status',
        id: this.id,
        workflow: this.workflow,
        value: this.s.customStatus.value,
      });
  }

  now(name?: string): Date {
    const s = this.s;

    s.guard('now');
    const key =
      name === undefined
        ? `now#${++s.nowCount}`
        : `now:${checkId(name, 'ctx.now() name', MAX_STEP_NAME_LENGTH - 4)}`;
    const slot = s.claim('now', key, false);

    if (slot?.entry?.state === 'done') return new Date(slot.entry.result as number);

    const t = s.now();

    if (slot && s.mode === 'live') {
      const e = s.entry(slot.seq, 'now', key, 'done', { result: t });

      s.rememberNow(e);
      s.journal.set(`now:${key}`, e); // a named now() asked again in this run gets the same time
    }

    return new Date(t);
  }

  random(): number {
    return this.rng.next();
  }

  uuid(): string {
    return this.rng.uuid(this.s.record.createdAt);
  }
}
