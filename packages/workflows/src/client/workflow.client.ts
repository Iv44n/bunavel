import { inject } from '@bunavel/core';
import {
  WorkflowError,
  WorkflowFailedError,
  WorkflowNotFoundError,
  WorkflowResultTimeoutError,
  WorkflowStateError,
  WorkflowTransactionRequiredError,
} from '../errors';
import type {
  PurgeOptions,
  PurgeResult,
  ResultOptions,
  SignalOptions,
  SignalTarget,
  StartWorkflowOptions,
  WorkflowHandle,
  WorkflowInstanceInfo,
  WorkflowListPage,
  WorkflowListQuery,
} from '../interfaces/client.interface';
import type { InputOf, OutputOf, WorkflowRef } from '../interfaces/workflow-context.interface';
import { WorkflowEngine } from '../engine/workflow-engine';
import { executorFor } from '../store/executor';
import { retryInstance } from '../store/retry-statements';
import { checkId, checkKey } from '../utils/identifiers';
import { toJson } from '../utils/json';
import { toMs } from '../utils/to-ms';
import { signalName, type WorkflowSignal } from '../workflow-signal';
import { FINAL_STATUSES, isFinal } from '../workflows.constants';
import type { Duration, WorkflowStatus } from '../workflows.types';
import { toInfo, toJournalInfo } from './info';
import { WorkflowSchedules } from './workflow-schedules';

/**
 * Start, signal, inspect and control workflow instances: `inject(WorkflowClient)`. Works in
 * every process, `worker: false` ones included.
 *
 *   const { id } = await client.start(FulfilOrder, order, { id: `order-${order.id}` });
 *   await client.signal(id, Approval, { approved: true });
 *   const receipt = await client.result<Receipt>(id, { timeout: '30s' });
 */
export class WorkflowClient {
  private readonly engine = inject(WorkflowEngine);
  private readonly store = this.engine.store;
  /** Schedules: upsert, remove, pause, resume, preview, list, trigger. */
  readonly schedules = inject(WorkflowSchedules);

  /**
   * Start an instance. With `transaction`, it's inserted in that transaction: it exists only
   * if the transaction commits. The same `id` again with the same input resolves the
   * existing instance (`created: false`); another input throws WorkflowIdConflictError.
   */
  async start<W extends WorkflowRef>(
    workflow: W,
    input: InputOf<W>,
    options: StartWorkflowOptions = {},
  ): Promise<WorkflowHandle<OutputOf<W>>> {
    const ex =
      options.transaction === undefined ? undefined : this.executor(options.transaction, 'start()');
    const { id, created } = await this.engine.create(workflow, input, options, ex);

    return { id, created, result: (o?: ResultOptions) => this.result<OutputOf<W>>(id, o) };
  }

  /** Start, then wait for the output (`timeout` bounds the wait, not the instance). */
  async startAndWait<W extends WorkflowRef>(
    workflow: W,
    input: InputOf<W>,
    options: StartWorkflowOptions = {},
    wait: ResultOptions = {},
  ): Promise<OutputOf<W>> {
    const handle = await this.start(workflow, input, options);

    return handle.result(wait);
  }

  /** Wait for an instance to end: its output, or WorkflowFailedError if it didn't complete. */
  async result<O = unknown>(id: string, options: ResultOptions = {}): Promise<O> {
    const timeoutMs =
      options.timeout === undefined ? undefined : toMs(options.timeout, 'result() timeout');
    const until = timeoutMs === undefined ? Infinity : performance.now() + timeoutMs;
    let interval = 5;

    for (;;) {
      options.signal?.throwIfAborted();
      const rec = await this.store.getInstance(id);

      if (!rec) throw new WorkflowNotFoundError(id);

      if (isFinal(rec.status)) {
        if (rec.status === 'completed') return rec.output as O;

        throw new WorkflowFailedError(id, rec.status, rec.error);
      }

      const left = until - performance.now();

      if (left <= 0) throw new WorkflowResultTimeoutError(id, timeoutMs!);

      await this.engine.waitLocal(id, Math.min(interval, left), options.signal);
      interval = Math.min(interval * 2, 250);
    }
  }

  /**
   * Send a signal to an instance (`id`) or to whatever waits on a key (`{ key }`). It's stored
   * until taken, each signal by one wait. A repeated `options.id` to the same target is a
   * no-op (`created: false`).
   */
  async signal<T>(
    target: SignalTarget,
    signal: WorkflowSignal<T> | string,
    payload: T,
    options: SignalOptions = {},
  ): Promise<{ id: string; created: boolean }> {
    const name = signalName(signal as WorkflowSignal<unknown> | string, 'signal name');
    const instanceId = typeof target === 'string' ? target : 'id' in target ? target.id : undefined;
    const key =
      typeof target === 'object' && 'key' in target ? checkKey(target.key, 'signal key') : null;

    if (instanceId === undefined && key === null)
      throw new TypeError('signal(): target must be an id or { key }');

    if (instanceId !== undefined) checkId(instanceId, 'signal target id');

    const id = options.id === undefined ? Bun.randomUUIDv7() : checkId(options.id, 'signal id');
    const ex =
      options.transaction === undefined
        ? undefined
        : this.executor(options.transaction, 'signal()');
    const now = this.engine.clock.now();
    const created = await this.store.insertSignal(
      {
        target: instanceId !== undefined ? `i:${instanceId}` : `k:${key}`,
        id,
        instanceId: instanceId ?? null,
        key: instanceId !== undefined ? null : key,
        name,
        payload: toJson(payload, 'signal payload'),
        createdAt: now,
      },
      now,
      ex,
    );

    if (created && !ex) this.engine.notify();

    return { id, created };
  }

  /** Cancel: compensations run, then it ends `cancelled`. `accepted: false` if it had ended. */
  cancel(id: string, reason?: string): Promise<{ accepted: boolean }> {
    return this.engine.cancel(checkId(id, 'id'), reason);
  }

  /** Stop now without compensations (it ends `cancelled`). */
  terminate(id: string, reason?: string): Promise<{ accepted: boolean }> {
    return this.engine.terminate(checkId(id, 'id'), reason);
  }

  /**
   * Run a `failed` or `cancelled` instance again from the start (its journal is cleared:
   * steps run again, with the same idempotency keys), or resume the compensations of a
   * `compensation_failed` one. Children that didn't complete start over with it (completed ones
   * are reused). Atomic: one transaction. `timeout: false` drops the deadline.
   */
  async retry(id: string, options: { timeout?: Duration | false } = {}): Promise<void> {
    const timeoutMs =
      options.timeout === false
        ? null
        : options.timeout === undefined
          ? undefined
          : toMs(options.timeout, 'retry() timeout');
    const r = await retryInstance(
      this.store,
      checkId(id, 'id'),
      this.engine.clock.now(),
      timeoutMs,
    );

    if (r.kind === 'missing') throw new WorkflowNotFoundError(id);

    if (r.kind === 'refused') throw new WorkflowStateError(id, r.status, 'retry');

    if (r.kind === 'child-busy')
      throw new WorkflowError(
        `can't retry workflow instance "${id}": its descendant "${r.childId}" is still running or unwinding (compensating, or its cancel is pending); retry once it ends`,
      );

    this.engine.events.emit({ type: 'workflow-retried', id, workflow: r.name });
    this.engine.notify();
  }

  /** Delete an instance and its journal. An unfinished one needs `force`. */
  async delete(id: string, options: { force?: boolean } = {}): Promise<boolean> {
    const rec = await this.store.getInstance(id);

    if (!rec) return false;

    if (!isFinal(rec.status) && !options.force)
      throw new WorkflowStateError(id, rec.status, 'delete');

    const deleted = await this.store.admin.delete(id);

    if (deleted) this.engine.events.emit({ type: 'workflow-deleted', id, workflow: rec.name });

    return deleted;
  }

  /** An instance, optionally with its journal and its children. */
  async getStatus(
    id: string,
    options: { journal?: boolean; children?: boolean } = {},
  ): Promise<WorkflowInstanceInfo> {
    const rec = await this.store.getInstance(id);

    if (!rec) throw new WorkflowNotFoundError(id);

    const info: { -readonly [K in keyof WorkflowInstanceInfo]: WorkflowInstanceInfo[K] } =
      toInfo(rec);

    if (options.journal) info.journal = (await this.store.journal.load(id)).map(toJournalInfo);

    if (options.children) info.children = (await this.store.admin.children(id)).map(toInfo);

    return info;
  }

  /** A page of instances, newest first. */
  async list(query: WorkflowListQuery = {}): Promise<WorkflowListPage> {
    const limit = Math.min(query.limit ?? 50, 500);
    let cursor: { createdAt: number; id: string } | undefined;

    if (query.cursor !== undefined) {
      const i = query.cursor.indexOf(':');

      cursor = { createdAt: Number(query.cursor.slice(0, i)), id: query.cursor.slice(i + 1) };

      if (i < 1 || !Number.isFinite(cursor.createdAt)) throw new TypeError('list(): bad cursor');
    }

    const statuses =
      query.status === undefined ? undefined : ([] as WorkflowStatus[]).concat(query.status);
    const rows = await this.store.admin.list({
      workflow: query.workflow,
      statuses,
      version: query.version,
      parentId: query.parentId,
      limit: limit + 1,
      cursor,
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);

    return {
      items: page.map(toInfo),
      nextCursor: rows.length > limit && last ? `${last.createdAt}:${last.id}` : undefined,
    };
  }

  /** Delete finished instances older than `olderThan` (unfinished ones are never touched). */
  purge(options: PurgeOptions): Promise<PurgeResult> {
    const now = this.engine.clock.now();
    const before =
      options.olderThan instanceof Date
        ? options.olderThan.getTime()
        : now - toMs(options.olderThan, 'purge() olderThan');
    const statuses =
      options.status === undefined
        ? FINAL_STATUSES
        : ([] as WorkflowStatus[]).concat(options.status);
    const bad = statuses.find((s) => !isFinal(s));

    if (bad) throw new TypeError(`purge(): status must be final, got ${bad}`);

    return this.store.admin.purge(before, statuses);
  }

  private executor(tx: unknown, where: string) {
    if (this.store.memory) throw new WorkflowTransactionRequiredError(where, 'memory');

    return executorFor(tx, where);
  }
}
