import type { SQL } from 'bun';
import type { ExecutionOutcome, InstanceRecord, KeyedWait } from '../interfaces/records.interface';
import { isFinal } from '../workflows.constants';
import { changed } from './rows';
import type { SqlWorkflowStore } from './sql-workflow-store';

/**
 * @internal Write how an execution ended, in one transaction, guarded by the lease: nothing is
 * written if `token` no longer holds the instance.
 *
 * Lost wakeups are ruled out two ways. A wake (signal, child end, cancel) bumps `wakes` and
 * makes a suspended instance runnable; it updates the instance row, so it waits for this
 * transaction or this one waits for it. If it came first, `wakes` no longer matches what the
 * execution started with, and the instance is made runnable now. Keyed signals wake through
 * the waits table instead, so both sides take the key's lock row first and this side then
 * looks for a signal that arrived meanwhile (one the wait hadn't already seen and passed over).
 */
export function saveOutcome(
  store: SqlWorkflowStore,
  token: string,
  record: InstanceRecord,
  o: ExecutionOutcome,
  now: number,
): Promise<boolean> {
  const n = store.names;
  const id = record.id;
  const final = isFinal(o.status);

  const update = (tx: SQL) => {
    const set: Record<string, unknown> = {
      status: o.status,
      locked_by: null,
      locked_until: null,
      updated_at: now,
    };

    if (o.output !== undefined) set.output = o.output;

    if (o.error !== undefined) set.error = o.error === null ? null : JSON.stringify(o.error);

    if (o.customStatus !== undefined) set.custom_status = o.customStatus.value;

    if (o.finishedAt !== null) set.finished_at = o.finishedAt;

    if (o.clearCancel) {
      set.cancel_requested = null;
      set.cancel_reason = null;
    }

    const later = o.availableAt === null ? tx`null` : tx`${o.availableAt}`;
    const available = final
      ? tx`null`
      : tx`case when wakes <> ${o.wakesSeen} then ${now} else ${later} end`;

    return tx`update ${tx(n.instances)} set ${tx(set)}, available_at = ${available}
      where id = ${id} and locked_by = ${token}`;
  };

  // Nothing but the instance row to write: one guarded statement (group-committed on SQLite).
  const alone =
    o.journal.length === 0 &&
    o.keyedWaits.length === 0 &&
    o.waitsRows === false &&
    !o.freeGroup &&
    !(final && record.parentId !== undefined);

  if (alone && store.dialect.name !== 'sqlite')
    return store.statement(async (sql) => changed(await update(sql)) > 0);

  if (alone) return store.saves.save(id, update);

  return store.transaction(async (tx: SQL) => {
    const lockKeys = [...new Set(o.keyedWaits.map((w) => `sig:${w.name}:${w.key}`))].sort();

    for (const key of lockKeys) await store.dialect.lockRow(tx, n.locks, key);

    if (changed(await update(tx)) === 0) return false;

    for (const e of o.journal) await store.journal.upsert(tx, id, e);

    await tx`delete from ${tx(n.waits)} where instance_id = ${id}`;

    if (!final && o.keyedWaits.length > 0 && (await recordKeyedWaits(tx, store, id, o.keyedWaits)))
      await tx`update ${tx(n.instances)} set available_at = ${now} where id = ${id}`;

    if (final && record.parentId !== undefined) await store.wake(record.parentId, now, tx);

    if (o.freeGroup) await freeGroup(tx, store, record, now);

    return true;
  });
}

/** Insert the waits rows; true if a signal the wait hasn't passed over is already pending. */
async function recordKeyedWaits(
  tx: SQL,
  store: SqlWorkflowStore,
  id: string,
  waits: KeyedWait[],
): Promise<boolean> {
  const n = store.names;
  const { head, tail } = store.dialect.insertIgnore('instance_id, name, wait_key');
  let arrived = false;

  for (const w of waits) {
    await tx`${tx.unsafe(head)} ${tx(n.waits)} (instance_id, name, wait_key)
             values (${id}, ${w.name}, ${w.key}) ${tx.unsafe(tail)}`;
    const skip = w.seen.length > 0 ? tx`and id not in ${tx(w.seen)}` : tx``;
    const [hit] = await tx`select 1 as hit from ${tx(n.signals)}
      where target = ${`k:${w.key}`} and name = ${w.name} and consumed_at is null ${skip} limit 1`;

    if (hit) arrived = true;
  }

  return arrived;
}

/**
 * A concurrency slot of the instance's (workflow, key) may have freed: instances a claim held
 * back for that group (pushed to a later `available_at`) become runnable now.
 */
export async function freeGroup(
  tx: SQL,
  store: SqlWorkflowStore,
  record: InstanceRecord,
  now: number,
): Promise<void> {
  await tx`update ${tx(store.names.instances)} set available_at = ${now}
    where name = ${record.name} and coalesce(concurrency_key, '') = ${record.concurrencyKey ?? ''}
      and status in ('pending', 'running') and locked_by is null
      and available_at is not null and available_at > ${now}`;
}
