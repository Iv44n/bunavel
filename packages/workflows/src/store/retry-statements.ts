import type { SQL } from 'bun';
import type { WorkflowStatus } from '../workflows.types';
import { opt } from './rows';
import type { SqlWorkflowStore } from './sql-workflow-store';

const NOT_COMPLETED = ['failed', 'cancelled', 'compensation_failed'];

/** @internal What `retry()` did: `restarted`, `resumed`, or why it couldn't. */
export type RetryResult =
  | { kind: 'restarted' | 'resumed'; name: string }
  | { kind: 'missing' }
  | { kind: 'refused'; status: WorkflowStatus }
  | { kind: 'child-busy'; childId: string };

/**
 * @internal `retry()`, in one transaction: the status-guarded update comes first, then the
 * journal goes. A `compensation_failed` instance resumes its compensations (its failed ones
 * are cleared). A `failed` or `cancelled` one starts over: journal cleared, status `pending`,
 * and the signals its old journal took handed back. Its children that didn't complete
 * (failed, cancelled, compensation_failed) are deleted, with their whole subtree, so
 * each runs again only when the parent's replay starts it; completed children are kept and
 * their results reused. A descendant still unwinding (compensating, or cancel requested)
 * refuses the retry (`child-busy`).
 */
export async function retryInstance(
  store: SqlWorkflowStore,
  id: string,
  now: number,
  timeoutMs: number | null | undefined,
): Promise<RetryResult> {
  const n = store.names;

  return store.transaction(async (tx) => {
    const [row] = await tx`select name, status, timeout_ms from ${tx(n.instances)} where id = ${id}
      ${tx.unsafe(store.dialect.forUpdate)}`;

    if (!row) return { kind: 'missing' };

    const status = String(row.status) as WorkflowStatus;
    const name = String(row.name);

    if (status === 'compensation_failed') {
      const ok = await store.update(
        id,
        { status: 'compensating', available_at: now, finished_at: null, updated_at: now },
        { statuses: ['compensation_failed'] },
        tx,
      );

      if (!ok) return { kind: 'refused', status };

      await tx`delete from ${tx(n.journal)}
        where instance_id = ${id} and kind = 'compensation' and state <> 'done'`;

      return { kind: 'resumed', name };
    }

    if (status !== 'failed' && status !== 'cancelled') return { kind: 'refused', status };

    const busy = (await busyDescendant(tx, store, id, 0)) ?? (await liveUnderDoomed(tx, store, id));

    if (busy) return { kind: 'child-busy', childId: busy };

    const timeout = timeoutMs === undefined ? (opt(row.timeout_ms) ?? null) : timeoutMs;
    const ok = await store.update(
      id,
      {
        status: 'pending',
        output: null,
        error: null,
        custom_status: null,
        cancel_requested: null,
        cancel_reason: null,
        timeout_ms: timeout,
        deadline_at: timeout === null ? null : now + timeout,
        available_at: now,
        locked_by: null,
        locked_until: null,
        started_at: null,
        finished_at: null,
        updated_at: now,
      },
      { statuses: ['failed', 'cancelled'] },
      tx,
    );

    if (!ok) return { kind: 'refused', status };

    await tx`delete from ${tx(n.journal)} where instance_id = ${id}`;
    await tx`delete from ${tx(n.waits)} where instance_id = ${id}`;
    await tx`update ${tx(n.signals)} set consumed_by = null, consumed_at = null where consumed_by = ${id}`;
    await deleteUnfinishedChildren(tx, store, id, 0);

    return { kind: 'restarted', name };
  });
}

/**
 * A descendant still unwinding: compensating, or unfinished with a cancel requested (it will
 * compensate). Reusing it would hand the retried parent its stale cancel.
 */
async function busyDescendant(
  tx: SQL,
  store: SqlWorkflowStore,
  id: string,
  depth: number,
): Promise<string | undefined> {
  if (depth > 32) return undefined;

  const children = (await tx`select id, status, cancel_requested from ${tx(store.names.instances)}
    where parent_id = ${id}`) as Array<{
    id: string;
    status: string;
    cancel_requested: string | null;
  }>;

  for (const c of children) {
    const unfinished = !['completed', ...NOT_COMPLETED].includes(c.status);

    if (c.status === 'compensating' || (unfinished && c.cancel_requested !== null)) return c.id;

    const deeper = await busyDescendant(tx, store, c.id, depth + 1);

    if (deeper) return deeper;
  }

  return undefined;
}

/**
 * An unfinished instance under a child that would be deleted (an abandoned grandchild still
 * running): deleting the subtree would take a live instance with it.
 */
async function liveUnderDoomed(
  tx: SQL,
  store: SqlWorkflowStore,
  id: string,
): Promise<string | undefined> {
  const n = store.names;
  const doomed = (await tx`select id from ${tx(n.instances)}
    where parent_id = ${id} and status in ${tx(NOT_COMPLETED)}`) as Array<{ id: string }>;

  const walk = async (pid: string, depth: number): Promise<string | undefined> => {
    if (depth > 32) return undefined;

    const kids =
      (await tx`select id, status from ${tx(n.instances)} where parent_id = ${pid}`) as Array<{
        id: string;
        status: string;
      }>;

    for (const k of kids) {
      if (!['completed', ...NOT_COMPLETED].includes(k.status)) return k.id;

      const deeper = await walk(k.id, depth + 1);

      if (deeper) return deeper;
    }

    return undefined;
  };

  for (const d of doomed) {
    const live = await walk(d.id, 0);

    if (live) return live;
  }

  return undefined;
}

/** Delete an instance and its whole subtree (no row is left pointing at a deleted parent). */
async function deleteTree(tx: SQL, store: SqlWorkflowStore, id: string, depth: number) {
  const n = store.names;

  if (depth < 32) {
    const kids = (await tx`select id from ${tx(n.instances)} where parent_id = ${id}`) as Array<{
      id: string;
    }>;

    for (const k of kids) await deleteTree(tx, store, k.id, depth + 1);
  }

  await tx`delete from ${tx(n.journal)} where instance_id = ${id}`;
  await tx`delete from ${tx(n.waits)} where instance_id = ${id}`;
  await tx`update ${tx(n.signals)} set consumed_by = null, consumed_at = null where consumed_by = ${id}`;
  await tx`delete from ${tx(n.signals)} where target = ${`i:${id}`}`;
  await tx`delete from ${tx(n.instances)} where id = ${id}`;
}

async function deleteUnfinishedChildren(
  tx: SQL,
  store: SqlWorkflowStore,
  id: string,
  depth: number,
) {
  if (depth > 32) return;

  const n = store.names;
  const children = (await tx`select id from ${tx(n.instances)}
    where parent_id = ${id} and status in ${tx(NOT_COMPLETED)}`) as Array<{ id: string }>;

  for (const c of children) {
    await deleteTree(tx, store, c.id, depth + 1);
  }
}
