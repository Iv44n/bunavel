import { runOutsideCall } from '@bunavel/core/internal';
import {
  WorkflowCancelledError,
  WorkflowError,
  WorkflowNonDeterminismError,
  WorkflowTimeoutError,
} from '../errors';
import type { ExecutionOutcome, InstanceRecord } from '../interfaces/records.interface';
import { serializeError, toJson } from '../utils/json';
import { longTimeout } from '../utils/timers';
import type { SerializedError, WorkflowStatus } from '../workflows.types';
import type { RegisteredWorkflow } from '../workflow.registry';
import { runCompensations, type UnwindResult } from './compensation';
import type { EngineHost } from './engine-host.interface';
import { releaseExecution, saveExecution } from './execution-save';
import { ExecutionState } from './execution-state';
import { isDefinitionError } from './journal-key';
import { WorkflowContextImpl } from './workflow-context';

/** Why an execution was stopped from outside. */
export type AbortReason = 'shutdown' | 'lease-lost' | 'cancel' | 'timeout';

type Driven =
  | { kind: 'returned'; value: unknown }
  | { kind: 'threw'; error: unknown }
  | { kind: 'quiet' }
  | { kind: 'aborted' };

type Unwind = { status: WorkflowStatus; reason: SerializedError };

/**
 * @internal One execution of a claimed instance, under its own lease token: replay `run()`
 * against the journal until it returns, throws, or can go no further (every durable operation
 * answered or halted), then write the outcome under the lease. A cancelled, compensating or
 * timed-out instance is unwound instead: replayed only as far as its journal goes, then
 * compensated.
 */
export class Execution {
  private readonly controller = new AbortController();
  abortReason: AbortReason | undefined;
  /** Settles once the execution has written its outcome (or given up). Never rejects. */
  done!: Promise<void>;
  private state: ExecutionState | undefined;

  constructor(
    private readonly host: EngineHost,
    readonly record: InstanceRecord,
    private readonly def: RegisteredWorkflow,
  ) {}

  get id(): string {
    return this.record.id;
  }
  /** The lease token. */
  get token(): string {
    return this.record.lockedBy ?? '';
  }

  /** Its outcome is saved (the lease was given up, not lost). */
  get released(): boolean {
    return this.state?.released ?? false;
  }

  /** Stop it: steps see their signal abort; their results still count if they finish. */
  abort(reason: AbortReason): void {
    if (this.controller.signal.aborted) return;
    this.abortReason = reason;
    this.controller.abort(new WorkflowError(`workflow execution stopped: ${reason}`));
  }

  start(): this {
    const run = () => this.run();
    const instrument = this.host.options.instrumentation?.execution;
    const r = this.record;
    const info = {
      id: r.id,
      workflow: this.def.name,
      version: this.def.version,
      execution: r.executions,
    };
    this.done = runOutsideCall(() => (instrument ? instrument(info, run) : run())).catch(
      (error: unknown) =>
        this.host.options.logger.error(`workflow instance "${r.id}" execution failed`, error),
    );
    return this;
  }

  private unwindOf(r: InstanceRecord): Unwind | undefined {
    if (r.cancelRequested)
      return {
        status: 'cancelled',
        reason: serializeError(new WorkflowCancelledError(r.cancelReason ?? 'cancelled')),
      };
    if (r.status === 'compensating') {
      // Resumed (or retried after compensation_failed): the reason is what started the unwind.
      const reason = r.error?.original ?? r.error ?? { name: 'Error', message: 'failed' };
      return { status: reason.name === 'WorkflowCancelledError' ? 'cancelled' : 'failed', reason };
    }
    if (r.deadlineAt !== undefined && this.host.clock.now() >= r.deadlineAt)
      return {
        status: 'failed',
        reason: serializeError(new WorkflowTimeoutError('workflow ran past its timeout')),
      };
    return undefined;
  }

  private async run(): Promise<void> {
    const r = this.record;
    const journal = await this.host.store.journal.load(r.id);
    const unwind = this.unwindOf(r);
    const s = new ExecutionState(
      this.host,
      r,
      this.def,
      journal,
      unwind ? 'unwind' : 'live',
      this.controller.signal,
    );
    this.state = s;
    s.onLeaseLost = () => {
      if (!this.controller.signal.aborted)
        this.host.events.emit({ type: 'lease-lost', id: r.id, workflow: r.name });
      this.abort('lease-lost');
    };
    if (!unwind)
      this.host.events.emit({
        type: 'workflow.started',
        id: r.id,
        workflow: r.name,
        execution: r.executions,
      });
    const driven = await this.drive(s);
    if (s.crash !== undefined) return this.giveBack(s.crash);
    if (driven.kind === 'aborted') return this.handBack();
    // Non-determinism ends it as is (its compensations may not match the journal); any other
    // definition error still undoes the steps that completed.
    if (s.fatal)
      return s.fatal instanceof WorkflowNonDeterminismError
        ? this.finish('failed', s.fatal)
        : this.compensate(unwind?.status ?? 'failed', unwind?.reason ?? serializeError(s.fatal));
    if (unwind) return this.compensate(unwind.status, unwind.reason);
    if (driven.kind === 'threw') return this.compensate('failed', serializeError(driven.error));
    if (driven.kind === 'quiet' && s.suspend) return this.suspend();
    // Returned (or quiet with nothing to wait on): complete, unless the journal has entries
    // this run never asked for (steps removed without a new version).
    const extra = s.unvisited();
    if (extra.length > 0)
      return this.finish(
        'failed',
        new WorkflowNonDeterminismError(
          `workflow "${r.name}" v${r.version}, instance "${r.id}": run() returned, but the journal has ${extra
            .slice(0, 3)
            .map((e) => `${e.kind} "${e.name}"`)
            .join(', ')} it never asked for; steps were removed or renamed without a new version`,
        ),
      );
    let output: string | null;
    try {
      output = toJson(
        driven.kind === 'returned' ? driven.value : undefined,
        `workflow "${r.name}" output`,
      );
    } catch (error) {
      return this.finish('failed', error);
    }
    await this.save({ status: 'completed', output, error: null });
  }

  /** Run `run()` until it settles, goes quiet, or is aborted. */
  private drive(s: ExecutionState): Promise<Driven> {
    const r = this.record;
    return new Promise<Driven>((resolve) => {
      let settled = false;
      const end = (d: Driven) => {
        if (settled) return;
        settled = true;
        s.closed = true; // whatever run() does from now on runs nothing
        cancelDeadline?.();
        resolve(d);
      };
      s.onQuiet = () => end({ kind: 'quiet' });
      const cancelDeadline =
        s.mode === 'live' && r.deadlineAt !== undefined
          ? longTimeout(
              () => this.abort('timeout'),
              Math.max(0, r.deadlineAt - this.host.clock.now()),
            )
          : undefined;
      this.controller.signal.addEventListener(
        'abort',
        () => void s.idle().then(() => end({ kind: 'aborted' })),
        {
          once: true,
        },
      );
      const ctx = new WorkflowContextImpl(s);
      let result: Promise<unknown>;
      try {
        result = Promise.resolve(this.def.instance.run(ctx, r.input));
      } catch (error) {
        result = Promise.reject(error);
      }
      // Once run() settles, nothing new runs, but every branch finishes replaying from the journal
      // (registering its compensations, visiting its entries) before the outcome is decided.
      const settle = (d: Driven) => {
        s.onQuiet = undefined;
        s.draining = true;
        // A returned run that visited its whole journal has nothing left to replay.
        if (d.kind === 'returned' && s.inflight === 0 && s.unvisited().length === 0) return end(d);
        void s.waitQuiet().then(() => end(d));
      };
      result.then(
        (value) => settle({ kind: 'returned', value }),
        (error: unknown) => settle({ kind: 'threw', error }),
      );
    });
  }

  private async suspend(): Promise<void> {
    const s = this.state!;
    const r = this.record;
    let wakeAt = s.suspend!.wakeAt;
    if (r.deadlineAt !== undefined)
      wakeAt = wakeAt === undefined ? r.deadlineAt : Math.min(wakeAt, r.deadlineAt);
    const saved = await this.save({
      status: 'suspended',
      availableAt: wakeAt ?? null,
      journal: [...s.takeNowValues(), ...s.pending],
      keyedWaits: s.keyedWaits,
    });
    if (saved) {
      this.host.events.emit({ type: 'workflow.suspended', id: r.id, workflow: r.name, wakeAt });
      if (wakeAt !== undefined) this.host.notify(wakeAt);
    }
  }

  private async compensate(status: WorkflowStatus, reason: SerializedError): Promise<void> {
    const s = this.state!;
    const r = this.record;
    if (s.compensations.length > 0 && r.status !== 'compensating') {
      const held = await this.host.store.update(
        r.id,
        {
          status: 'compensating',
          error: JSON.stringify(reason),
          updated_at: this.host.clock.now(),
        },
        { token: this.token },
      );
      if (!held) return;
    }
    let result: UnwindResult;
    try {
      result = await runCompensations(s, reason);
    } catch (error) {
      // A definition error (a throwing backoff) ends it; a store failure runs it again later.
      if (!isDefinitionError(error)) return this.giveBack(error);
      return void (await this.save({
        status: 'compensation_failed',
        error: { ...serializeError(error), original: reason },
      }));
    }
    if (result.kind === 'aborted') return this.handBack();
    if (result.kind === 'retry')
      return void (await this.save({
        status: 'compensating',
        error: reason,
        availableAt: result.wakeAt,
      }));
    if (result.kind === 'failed')
      return void (await this.save({
        status: 'compensation_failed',
        error: { ...serializeError(result.error), original: reason },
      }));
    return this.finish(status, reason);
  }

  private async finish(status: WorkflowStatus, error: unknown): Promise<void> {
    await this.save({ status, error: serializeError(error) });
  }

  private save(o: Partial<ExecutionOutcome> & { status: WorkflowStatus }): Promise<boolean> {
    return saveExecution(this.host, this.state!, this.def, o);
  }

  /** Stopped from outside: hand it back to run now (unless the lease is gone anyway). */
  private async handBack(): Promise<void> {
    if (this.abortReason === 'lease-lost') return;
    await releaseExecution(this.host, this.state!, this.def, this.host.clock.now());
  }

  /** The store failed mid-run: hand the instance back to run again after a pause. */
  private async giveBack(error: unknown): Promise<void> {
    this.host.options.logger.error(
      `workflow instance "${this.id}": the store failed during its execution; it will run again`,
      error,
    );
    const now = this.host.clock.now();
    await releaseExecution(this.host, this.state!, this.def, now + 1000).catch(() => {});
  }
}
