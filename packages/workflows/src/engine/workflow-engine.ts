import { inject } from '@bunavel/core';
import { WorkflowCancelledError, WorkflowIdConflictError, WorkflowNotFoundError } from '../errors';
import type { InstanceRecord, NewInstance } from '../interfaces/records.interface';
import type { WorkflowRef } from '../interfaces/workflow-context.interface';
import { SqlWorkflowStore } from '../store/sql-workflow-store';
import type { RawExecutor } from '../store/executor';
import { serializeError } from '../utils/json';
import { WorkflowEvents } from '../workflow-events';
import { WorkflowRegistry } from '../workflow.registry';
import { isFinal, WORKFLOWS_OPTIONS } from '../workflows.constants';
import type { WorkflowStatus } from '../workflows.types';
import type { EngineHost } from './engine-host.interface';
import { buildInstance, type BuildOptions } from './instance-builder';

const ACTIVE: WorkflowStatus[] = ['pending', 'running', 'suspended', 'compensating'];

/**
 * @internal The engine's shared core: what executions need from the process (child creation,
 * parent-close handling, wakeups) and the instance changes the client and the worker share
 * (start, cancel, terminate), plus local notifications for `result()` waiters.
 */
export class WorkflowEngine implements EngineHost {
  readonly options = inject(WORKFLOWS_OPTIONS);
  readonly store = inject(SqlWorkflowStore);
  readonly registry = inject(WorkflowRegistry);
  readonly events = inject(WorkflowEvents);
  readonly clock = this.options.clock;
  readonly token = Bun.randomUUIDv7();
  private readonly wakeListeners = new Set<(at?: number) => void>();
  private readonly cancelListeners = new Set<(id: string, mode: 'cancel' | 'terminate') => void>();
  private readonly finishWaiters = new Map<string, Set<() => void>>();

  /** Insert a new instance; a repeated id with the same workflow and input is not an error. */
  async create(
    ref: WorkflowRef,
    input: unknown,
    options: BuildOptions,
    ex?: RawExecutor,
  ): Promise<{ id: string; created: boolean; row: NewInstance }> {
    const row = buildInstance(this.registry, ref, input, options, this.clock.now());
    const result = await this.store.createInstance(row, ex);

    if (!result.created && (result.name !== row.name || result.inputHash !== row.inputHash))
      throw new WorkflowIdConflictError(row.id);

    if (result.created && !ex) this.notify();

    return { id: row.id, created: result.created, row };
  }

  async createChild(row: NewInstance): Promise<void> {
    const result = await this.store.createInstance(row);

    if (!result.created && (result.name !== row.name || result.inputHash !== row.inputHash))
      throw new WorkflowIdConflictError(row.id);
  }

  /** Cancel: compensations run on a worker. A pending instance no worker holds is cancelled at once. */
  async cancel(id: string, reason?: string): Promise<{ accepted: boolean }> {
    const rec = await this.store.getInstance(id);

    if (!rec) throw new WorkflowNotFoundError(id);

    if (isFinal(rec.status)) return { accepted: false };

    const now = this.clock.now();
    const error = JSON.stringify(serializeError(new WorkflowCancelledError(reason ?? 'cancelled')));

    if (rec.status === 'pending') {
      const direct = await this.store.update(
        id,
        {
          status: 'cancelled',
          error,
          cancel_reason: reason ?? null,
          available_at: null,
          finished_at: now,
          updated_at: now,
        },
        { statuses: ['pending'], unlocked: now },
      );

      if (direct) {
        await this.ended(rec, 'cancelled', reason, now);

        return { accepted: true };
      }
    }

    const flagged = await this.store.update(
      id,
      {
        cancel_requested: 'cancel',
        cancel_reason: reason ?? null,
        available_at: now,
        updated_at: now,
      },
      { statuses: ACTIVE },
    );

    if (flagged) {
      // Bumps `wakes`: an execution suspending right now sees it and stays runnable.
      await this.store.wake(id, now);

      for (const l of this.cancelListeners) l(id, 'cancel');

      this.notify();
    }

    return { accepted: flagged };
  }

  /** Terminate: stop now, no compensations; it ends `cancelled`. */
  async terminate(id: string, reason?: string): Promise<{ accepted: boolean }> {
    const rec = await this.store.getInstance(id);

    if (!rec) throw new WorkflowNotFoundError(id);

    const now = this.clock.now();
    const error = JSON.stringify(
      serializeError(new WorkflowCancelledError(`terminated${reason ? `: ${reason}` : ''}`)),
    );
    const done = await this.store.update(
      id,
      {
        status: 'cancelled',
        error,
        cancel_requested: null,
        cancel_reason: reason ?? null,
        locked_by: null,
        locked_until: null,
        available_at: null,
        finished_at: now,
        updated_at: now,
      },
      { statuses: ACTIVE },
    );

    if (!done) return { accepted: false };

    for (const l of this.cancelListeners) l(id, 'terminate');

    await this.ended(rec, 'cancelled', reason, now);

    return { accepted: true };
  }

  /** Bookkeeping for an instance the client ended (no execution saw it end). */
  private async ended(
    rec: InstanceRecord,
    status: WorkflowStatus,
    reason: string | undefined,
    now: number,
  ) {
    if (rec.parentId !== undefined) {
      await this.store.wake(rec.parentId, now);
      this.notify();
    }

    // Before the event (a listener may retry() it); the instance is already ended, so a
    // failure here is only reported.
    await this.closeChildren(rec.id).catch((e: unknown) =>
      this.options.logger.warn(`applying parentClose to children of "${rec.id}" failed`, e),
    );

    if (status === 'cancelled')
      this.events.emit({ type: 'workflow.cancelled', id: rec.id, workflow: rec.name, reason });

    this.finished(rec.id);
  }

  async closeChildren(id: string): Promise<void> {
    for (const child of await this.store.admin.children(id)) {
      if (isFinal(child.status)) continue;

      // The parent was retried meanwhile: its children are its own again.
      const parent = await this.store.getInstance(id);

      if (!parent || !isFinal(parent.status)) return;

      const policy = child.parentClose ?? 'cancel';

      if (policy === 'cancel') await this.cancel(child.id, `parent "${id}" ended`);
      else if (policy === 'terminate') await this.terminate(child.id, `parent "${id}" ended`);
    }
  }

  notify(at?: number): void {
    for (const l of this.wakeListeners) l(at);
  }

  /** @internal The worker listens here for local wakeups. */
  onWake(listener: (at?: number) => void): () => void {
    this.wakeListeners.add(listener);

    return () => this.wakeListeners.delete(listener);
  }

  /** @internal The worker aborts a local execution of a cancelled or terminated instance. */
  onCancel(listener: (id: string, mode: 'cancel' | 'terminate') => void): () => void {
    this.cancelListeners.add(listener);

    return () => this.cancelListeners.delete(listener);
  }

  finished(id: string): void {
    const waiters = this.finishWaiters.get(id);

    if (!waiters) return;

    this.finishWaiters.delete(id);

    for (const w of waiters) w();
  }

  /** Resolves when this process sees `id` end (or after `ms`, whichever is first). */
  waitLocal(id: string, ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const set = this.finishWaiters.get(id) ?? new Set<() => void>();

      this.finishWaiters.set(id, set);

      const done = () => {
        clearTimeout(timer);
        set.delete(done);

        if (set.size === 0 && this.finishWaiters.get(id) === set) this.finishWaiters.delete(id);

        signal?.removeEventListener('abort', done);
        resolve();
      };

      const timer = setTimeout(done, ms);

      set.add(done);
      signal?.addEventListener('abort', done, { once: true });
    });
  }
}
