import { inject } from '@bunavel/core';
import { SHUTDOWN_SIGNAL } from '@bunavel/http';
import { WorkflowSchedules } from '../client/workflow-schedules';
import { Execution } from '../engine/execution';
import { WorkflowEngine } from '../engine/workflow-engine';
import type { InstanceRecord, JournalRecord } from '../interfaces/records.interface';
import { settleWithin } from '../utils/timers';
import { WorkflowScheduler } from './scheduler';
import { UnreadableInstances } from './unreadable';
import { Wakeup } from './wakeup';

/** What `drain()` did. */
export interface DrainResult {
  /** Executions run (an instance resumed three times counts three). */
  readonly executions: number;
  /** Schedule occurrences started. */
  readonly occurrences: number;
}

/**
 * Claims due instances and runs them: `inject(WorkflowWorker)`. Started at bootstrap unless
 * `worker: false`. Claims are leases (`leaseDuration`, renewed every third of it): a crashed
 * worker's instances are taken over by another once its leases expire.
 *
 * On shutdown it stops claiming as `app.close()` starts, aborts its running steps (their
 * `signal`, which is also their call signal), waits up to `shutdownTimeout` for them, and hands
 * back whatever is still running.
 */
export class WorkflowWorker {
  private readonly engine = inject(WorkflowEngine);
  private readonly schedulesApi = inject(WorkflowSchedules);
  private readonly shutdownSignal = inject(SHUTDOWN_SIGNAL, { optional: true });
  private readonly options = this.engine.options;
  private readonly store = this.engine.store;
  private readonly wakeup = new Wakeup(this.options.logger);
  private readonly scheduler = new WorkflowScheduler(
    this.engine,
    this.schedulesApi,
    this.options.worker.pollInterval,
    this.options.worker.leaseDuration,
  );
  private readonly running = new Map<string, Execution>();
  private stopper: AbortController | undefined;
  private loop: Promise<void> | undefined;
  private leaseTimer: ReturnType<typeof setInterval> | undefined;
  private dueAt: number | undefined;
  private unsubscribe: Array<() => void> = [];
  private executions = 0;
  private occurrences = 0;
  private stopping = false;
  private readonly unreadable = new UnreadableInstances(this.engine);
  private synced: Promise<void> | undefined;

  /** Executions running in this process. */
  get busy(): number {
    return this.running.size;
  }

  /** True while the background loop runs. */
  get active(): boolean {
    return this.loop !== undefined && !this.stopper?.signal.aborted;
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.syncDeclared();
    this.subscribe();

    if (!this.options.worker.enabled || this.shutdownSignal?.aborted) return;

    await this.start();
    this.shutdownSignal?.addEventListener('abort', () => this.stopper?.abort(), { once: true });
  }

  /** Upsert the schedules declared on `@Workflow` (once; a failure is retried next time). */
  private syncDeclared(): Promise<void> {
    return (this.synced ??= this.scheduler.syncDeclared().catch((error: unknown) => {
      this.synced = undefined;
      throw error;
    }));
  }

  beforeApplicationShutdown(): Promise<void> {
    return this.stop();
  }

  private subscribe(): void {
    if (this.unsubscribe.length > 0) return;

    this.unsubscribe.push(
      this.engine.onWake((at) => {
        if (at !== undefined) this.dueAt = this.dueAt === undefined ? at : Math.min(this.dueAt, at);

        this.wakeup.wake();
      }),
      this.engine.onCancel((id, mode) =>
        this.running.get(id)?.abort(mode === 'cancel' ? 'cancel' : 'lease-lost'),
      ),
    );
    const off = this.engine.clock.onAdvance?.(() => this.wakeup.wake());

    if (off) this.unsubscribe.push(off);
  }

  /** Start the background loop (bootstrap does, unless `worker: false`). Idempotent. */
  async start(): Promise<void> {
    if (this.loop) return;

    this.stopping = false;
    this.subscribe();

    if (this.store.channel && this.options.worker.listen)
      await this.wakeup.listen(this.store.sql, this.store.channel);

    const stopper = new AbortController();

    this.stopper = stopper;
    this.loop = this.run(stopper.signal);
  }

  private async run(signal: AbortSignal): Promise<void> {
    const { pollInterval, concurrency } = this.options.worker;

    while (!signal.aborted) {
      let claimed = 0;

      try {
        claimed = await this.tick();
      } catch (error) {
        this.options.logger.error(
          'workflow worker round failed; retrying after the poll interval',
          error,
        );
      }

      if (signal.aborted) break;

      if (claimed > 0 && this.running.size < concurrency) continue;

      const now = this.engine.clock.now();
      const due = this.dueAt;

      this.dueAt = undefined;
      const wait =
        due === undefined ? pollInterval : Math.min(pollInterval, Math.max(0, due - now));

      await this.wakeup.wait(wait, signal);
    }
  }

  /** One round: fire due schedules, then claim and start up to the free capacity. */
  private async tick(foreground = false): Promise<number> {
    const occurrences = await this.scheduler.tick();
    const free = this.options.worker.concurrency - this.running.size;

    if (free <= 0) return occurrences;

    const rows = await this.store.claimWithJournals({
      now: this.engine.clock.now(),
      leaseMs: this.options.worker.leaseDuration,
      max: free,
      workflows: this.engine.registry.claimDefinitions(),
      // Never run an instance twice at once here, even if its lease lapsed meanwhile.
      exclude: [...this.running.keys()],
      blockedDelayMs: this.options.worker.leaseDuration,
    });
    const now = this.engine.clock.now();

    if (this.stopping && !foreground) {
      // Claimed while shutting down: hand them straight back.
      await Promise.all(rows.map((c) => this.giveBack('record' in c ? c.record : c, now, now)));

      return 0;
    }

    let started = 0;
    const unreadable: Array<Promise<void>> = [];

    for (const c of rows) {
      if ('record' in c) {
        this.execute(c.record, c.journal);
        started++;
      } // Its stored state can't be read: hand it back (in the end, fail it); run the rest.
      else unreadable.push(this.unreadable.handle(c.id, c.token, c.error, now));
    }

    await Promise.all(unreadable);
    this.occurrences += occurrences;

    return started;
  }

  private giveBack(
    r: { id: string; token?: string; lockedBy?: string },
    at: number,
    now: number,
  ): Promise<boolean> {
    return this.store.release(r.token ?? r.lockedBy!, r.id, at, now).catch(() => false);
  }

  private execute(row: InstanceRecord, journal: JournalRecord[]): void {
    const def = this.engine.registry.find(row.name, row.version);

    if (!def) {
      // Can't happen (claims filter by registered versions), but never strand the lease.
      void this.store.release(
        row.lockedBy!,
        row.id,
        this.engine.clock.now(),
        this.engine.clock.now(),
      );

      return;
    }

    const execution = new Execution(this.engine, row, def, journal).start();

    this.executions++;
    this.running.set(row.id, execution);
    this.armLeases();
    void execution.done.finally(() => {
      if (this.running.get(row.id) === execution) this.running.delete(row.id);

      if (this.running.size === 0) this.disarmLeases();

      this.wakeup.wake();
    });
  }

  private armLeases(): void {
    if (this.leaseTimer) return;

    const every = Math.max(10, Math.floor(this.options.worker.leaseDuration / 3));

    this.leaseTimer = setInterval(() => void this.renew(), every);
  }

  private disarmLeases(): void {
    clearInterval(this.leaseTimer);
    this.leaseTimer = undefined;
  }

  /** Renew every lease this process holds; abort executions that lost theirs or were cancelled. */
  private async renew(): Promise<void> {
    const executions = [...this.running.values()];

    if (executions.length === 0) return;

    try {
      const now = this.engine.clock.now();
      const held = await this.store.renew(
        executions.map((e) => e.token),
        now + this.options.worker.leaseDuration,
      );
      const byToken = new Map(held.map((h) => [h.token, h]));

      for (const execution of executions) {
        const id = execution.id;
        const h = byToken.get(execution.token);

        if (!h) {
          if (execution.released) continue; // saved and finishing up (closing its children)

          execution.abort('lease-lost');
          this.engine.events.emit({ type: 'lease-lost', id, workflow: execution.record.name });
        } else if (h.cancel && !execution.record.cancelRequested) execution.abort('cancel');
      }
    } catch (error) {
      this.options.logger.warn('renewing workflow leases failed; retrying', error);
    }
  }

  /** Wake the loop now instead of at its next poll. */
  notify(): void {
    this.wakeup.wake();
  }

  /**
   * Run everything due now to rest, in the foreground (tests, `worker: false` processes):
   * fire due schedules, claim and run instances until none is due and none runs. With
   * `advanceTimers` and a `ManualWorkflowClock`, jump the clock to the next instance timer (a
   * sleep, a wait's timeout, a retry's backoff) whenever only timers are left, until none is
   * (instances waiting on signals stay put). Schedules fire as the clock passes their times;
   * they never pull it forward, or a recurring one would drain forever.
   */
  async drain(options: { advanceTimers?: boolean; maxRounds?: number } = {}): Promise<DrainResult> {
    await this.syncDeclared();
    const startExecutions = this.executions;
    const startOccurrences = this.occurrences;
    const clock = this.engine.clock as { set?: (t: number) => void; now(): number };

    for (let round = 0; round < (options.maxRounds ?? 10_000); round++) {
      const claimed = await this.tick(true);
      const waited = this.running.size;

      await Promise.all([...this.running.values()].map((e) => e.done));

      if (claimed > 0 || waited > 0 || this.running.size > 0) continue;

      if (!options.advanceTimers || typeof clock.set !== 'function') break;

      const next = await this.store.admin.nextDue(this.engine.registry.names());

      if (next === undefined || next <= clock.now()) break;

      clock.set(next);
    }

    return {
      executions: this.executions - startExecutions,
      occurrences: this.occurrences - startOccurrences,
    };
  }

  /** Stop claiming, abort running steps, wait up to `shutdownTimeout`, hand back the rest. */
  async stop(): Promise<void> {
    this.stopping = true;
    this.stopper?.abort();
    await this.wakeup.unlisten();

    for (const off of this.unsubscribe.splice(0)) off();

    const loop = this.loop;

    this.loop = undefined;

    for (const e of this.running.values()) e.abort('shutdown');

    const { shutdownTimeout } = this.options.worker;
    const all = Promise.all([...this.running.values()].map((e) => e.done));

    if (!(await settleWithin(all, shutdownTimeout))) {
      this.options.logger.warn(
        `${this.running.size} workflow execution(s) still running after ${shutdownTimeout}ms; handing them back`,
      );
      const now = this.engine.clock.now();

      await Promise.all(
        [...this.running.values()].map((e) =>
          this.store.release(e.token, e.id, now, now).catch(() => false),
        ),
      );
    }

    if (loop) await settleWithin(loop, 1000);

    this.disarmLeases();
  }
}
