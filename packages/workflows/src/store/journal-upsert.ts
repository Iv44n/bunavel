import type { SQL } from 'bun';
import type { JournalRecord, SignalRecord } from '../interfaces/records.interface';
import { decodeJournal, encodeJournal } from './rows';
import type { SqlWorkflowStore } from './sql-workflow-store';

type Row = Record<string, unknown>;

const keyOf = (kind: unknown, name: unknown) => `${String(kind)}\u0000${String(name)}`;

/** Columns an upsert may change; `state` last (MySQL's guarded assignments read it). */
export const JOURNAL_COLUMNS = [
  'seq',
  'result',
  'error',
  'attempts',
  'wake_at',
  'progress',
  'started_at',
  'finished_at',
  'state',
];

/** Only a pending entry is ever overwritten. */
const KEEP = "state <> 'pending'";

/** The upsert tail that leaves a finished entry as it is. */
export function upsertTail(store: SqlWorkflowStore): string {
  const n = store.names;

  return store.dialect.upsertTail(
    'instance_id, kind, name',
    JOURNAL_COLUMNS,
    n.quote(n.journal),
    KEEP,
  );
}

/** The columns a journal row is inserted with, in order. */
export const INSERT_COLUMNS = [
  'instance_id',
  'seq',
  'kind',
  'name',
  'state',
  'result',
  'error',
  'attempts',
  'wake_at',
  'progress',
  'started_at',
  'finished_at',
] as const;

/** Postgres types its parameters from context, and a select list has none: cast them. */
const PG_TYPES: Record<string, string> = {
  seq: 'integer',
  attempts: 'integer',
  wake_at: 'bigint',
  started_at: 'bigint',
  finished_at: 'bigint',
};

/** A select-list placeholder for column `c` (cast on Postgres). */
export function selectParam(store: SqlWorkflowStore, n: number, c: string): string {
  const p = store.dialect.placeholder(n);

  return store.dialect.name === 'postgres' ? `${p}::${PG_TYPES[c] ?? 'text'}` : p;
}

/**
 * @internal The entries as journaled, or undefined when `token` no longer holds the instance:
 * the slow path after a batch that couldn't tell (tokens are never reused, so a lease gone now
 * was gone when the batch ran).
 */
export async function readBack(
  store: SqlWorkflowStore,
  sql: SQL,
  id: string,
  token: string,
  entries: JournalRecord[],
): Promise<JournalRecord[] | undefined> {
  const n = store.names;
  const [held] =
    await sql`select 1 as held from ${sql(n.instances)} where id = ${id} and locked_by = ${token}`;

  if (!held) return undefined;

  const rows = (await sql`select * from ${sql(n.journal)} where instance_id = ${id}
    and name in ${sql([...new Set(entries.map((e) => e.name))])}`) as Row[];
  const byKey = new Map(rows.map((r) => [keyOf(r.kind, r.name), r]));

  return entries.map((e) => {
    const row = byKey.get(keyOf(e.kind, e.name));

    return row ? decodeJournal(row) : e;
  });
}

const consumeTexts = new WeakMap<SqlWorkflowStore, string>();

/**
 * @internal Postgres: lease check (share lock), signal update and journal upsert in one
 * statement. The sub-statements share a snapshot, so each feeds the next through its rows: the
 * update runs only if the lease held, the upsert only if the update took the signal.
 */
export async function consumeInOne(
  store: SqlWorkflowStore,
  sql: SQL,
  instanceId: string,
  token: string,
  s: SignalRecord,
  entry: JournalRecord,
  now: number,
): Promise<'taken' | 'lost' | 'fenced'> {
  let text = consumeTexts.get(store);

  if (!text) {
    const n = store.names;
    const values = INSERT_COLUMNS.map((c, i) => selectParam(store, i + 6, c)).join(', ');

    text = `with f as (
        select 1 from ${n.quote(n.instances)} where id = $1 and locked_by = $2 for share
      ), s as (
        update ${n.quote(n.signals)} set consumed_by = $1, consumed_at = $3
         where target = $4 and id = $5 and consumed_at is null and exists (select 1 from f)
        returning 1
      ), j as (
        insert into ${n.quote(n.journal)} (${INSERT_COLUMNS.join(', ')})
        select ${values} where exists (select 1 from s)
        ${upsertTail(store)}
        returning 1
      )
      select (select count(*) from f) as held, (select count(*) from s) as taken,
        (select count(*) from j) as journaled`;
    consumeTexts.set(store, text);
  }

  const row = encodeJournal(instanceId, entry);
  const params = [instanceId, token, now, s.target, s.id, ...INSERT_COLUMNS.map((c) => row[c])];
  const [r] = await sql.unsafe(text, params as never[]);

  if (Number(r?.held) === 0) return 'fenced';

  return Number(r?.taken) === 0 ? 'lost' : 'taken';
}
