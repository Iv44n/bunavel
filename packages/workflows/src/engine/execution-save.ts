import type { ExecutionOutcome, InstanceRecord } from '../interfaces/records.interface';
import { freeGroup } from '../store/outcome';
import { toJson } from '../utils/json';
import type { RegisteredWorkflow } from '../workflow.registry';
import type { WorkflowStatus } from '../workflows.types';
import type { EngineHost } from './engine-host.interface';
import type { ExecutionState } from './execution-state';

/** @internal What a save is made for: an execution's state, or a bare leased instance. */
export type SaveSource = Pick<ExecutionState, 'record' | 'token' | 'customStatus' | 'waitsRows'> & {
  released: boolean;
};

/**
 * @internal Write an execution's outcome under its lease; then report a final one (events,
 * local `result()` waiters) and apply `parentClose` to its children. False if the lease was
 * lost (nothing was written).
 */
export async function saveExecution(
  host: EngineHost,
  s: SaveSource,
  def: Pick<RegisteredWorkflow, 'concurrency'>,
  o: Partial<ExecutionOutcome> & { status: WorkflowStatus },
): Promise<boolean> {
  const { store, clock, events } = host;
  const r = s.record;
  const final = o.status !== 'suspended' && o.status !== 'compensating';
  const now = clock.now();
  const outcome: ExecutionOutcome = {
    availableAt: null,
    journal: [],
    keyedWaits: [],
    ...o,
    customStatus: s.customStatus
      ? { value: toJson(s.customStatus.value, 'custom status') }
      : undefined,
    wakesSeen: r.wakes,
    finishedAt: final ? now : null,
    clearCancel: final,
    freeGroup: def.concurrency !== undefined,
    waitsRows: s.waitsRows,
  };
  const saved = await store.save(s.token, r, outcome, now);

  if (saved) s.released = true;

  if (!saved) {
    events.emit({ type: 'lease-lost', id: r.id, workflow: r.name });

    return false;
  }

  if (def.concurrency) host.notify();

  if (!final) return true;

  // Children first: a listener of the final event may retry() the instance right away.
  await host
    .closeChildren(r.id)
    .catch((e: unknown) =>
      host.options.logger.warn(`applying parentClose to children of "${r.id}" failed`, e),
    );
  reportFinal(host, r, o.status, outcome.error ?? undefined, now);

  return true;
}

function reportFinal(
  host: EngineHost,
  r: InstanceRecord,
  status: WorkflowStatus,
  error: ExecutionOutcome['error'] | undefined,
  now: number,
): void {
  const { events } = host;
  const base = { id: r.id, workflow: r.name };

  if (status === 'completed')
    events.emit({ type: 'workflow.completed', ...base, durationMs: now - r.createdAt });
  else if (status === 'cancelled')
    events.emit({ type: 'workflow.cancelled', ...base, reason: r.cancelReason });
  else if (status === 'compensation_failed' && error)
    events.emit({ type: 'workflow.compensation-failed', ...base, error });
  else if (error) events.emit({ type: 'workflow.failed', ...base, error });

  if (r.parentId !== undefined) host.notify();

  host.finished(r.id);
}

/**
 * @internal Hand an instance back unchanged (runnable at `at`) under the execution's lease; a
 * limited workflow's group may run again.
 */
export async function releaseExecution(
  host: EngineHost,
  s: ExecutionState,
  def: RegisteredWorkflow,
  at: number,
): Promise<void> {
  const now = host.clock.now();
  const released = await host.store.release(s.token, s.id, at, now);

  if (released && def.concurrency) {
    await host.store.exec((sql) => freeGroup(sql, host.store, s.record, now));
    host.notify();
  }
}
