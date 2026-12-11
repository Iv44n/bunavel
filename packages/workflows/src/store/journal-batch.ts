import type { SQL } from 'bun';
import type { JournalRecord } from '../interfaces/records.interface';
import { INSERT_COLUMNS, selectParam, upsertTail } from './journal-upsert';
import { changed, decodeJournal, encodeJournal } from './rows';
import type { SqlWorkflowStore } from './sql-workflow-store';

type Row = Record<string, unknown>;

/** @internal One execution's journal write: its entries, fenced by its lease token. */
export interface JournalWrite {
  id: string;
  token: string;
  entries: JournalRecord[];
}

/**
 * @internal Per write: the entries as journaled, `undefined` when the lease is gone, or `null`
 * when the statement can't tell (read it back alone).
 */
export type WriteResult = JournalRecord[] | undefined | null;

/** Rows per statement at most. */
export const MAX_BATCH_ROWS = 64;

const rowKey = (id: unknown, kind: unknown, name: unknown) =>
  `${String(id)}\u0000${String(kind)}\u0000${String(name)}`;

/** Statement texts by store and row count: built once, so drivers reuse their prepared form. */
const texts = new WeakMap<SqlWorkflowStore, Map<number, string>>();

function batchText(store: SqlWorkflowStore, count: number): string {
  let byCount = texts.get(store);

  if (!byCount) texts.set(store, (byCount = new Map()));

  const cached = byCount.get(count);

  if (cached) return cached;

  const { dialect, names: n } = store;
  const journal = n.quote(n.journal);
  const instances = n.quote(n.instances);
  const cols = INSERT_COLUMNS.join(', ');
  let p = 0;
  const row = () => INSERT_COLUMNS.map((c) => selectParam(store, ++p, c)).join(', ');
  const fence = () =>
    `select 1 from ${instances} where id = ${selectParam(store, ++p, 'id')} and locked_by = ${selectParam(store, ++p, 'token')} ${dialect.forShare}`;
  let text: string;

  if (dialect.name === 'sqlite') {
    // The lease is checked first in the same IMMEDIATE transaction: nothing writes meanwhile.
    const values = Array.from({ length: count }, row);

    text = `insert into ${journal} (${cols}) values (${values.join('), (')}) ${upsertTail(store)}`;
  } else if (dialect.name === 'mysql') {
    // One fenced select per row, `union all`: no derived table, whose parameter columns MySQL
    // types as short strings (it would cut long results).
    const selects = Array.from({ length: count }, () => {
      const values = row();

      return `(select ${values} from ${instances} where id = ? and locked_by = ? ${dialect.forShare})`;
    });

    text = `insert into ${journal} (${cols}) ${selects.join(' union all ')} ${upsertTail(store)}`;
  } else {
    const values = Array.from({ length: count }, () => `(${row()})`).join(', ');

    text = `insert into ${journal} (${cols}) select * from (values ${values}) v (${cols})
      where exists (${fence()}) ${upsertTail(store)} returning kind, name`;
  }

  byCount.set(count, text);

  return text;
}

/**
 * @internal Upsert entries in ONE statement, fenced by the lease: inserted only if the token
 * holds the instance. On Postgres and MySQL the batch is one execution's (one instance, one
 * token), and the lease is read with a share lock, so the statement waits for a claim that is
 * changing `locked_by` and then sees its commit (a stolen lease fences the rows off). SQLite
 * batches every execution's writes and checks their leases first, in its IMMEDIATE transaction.
 * A finished entry is never overwritten (the upsert's guard).
 */
export async function writeBatch(
  store: SqlWorkflowStore,
  sql: SQL,
  writes: JournalWrite[],
): Promise<WriteResult[]> {
  const order = writes.map((_, i) => i);
  const results: WriteResult[] = writes.map(() => null);
  let live = order;

  if (store.dialect.name === 'sqlite') {
    const ids = [...new Set(writes.map((w) => w.id))];
    const held = (await sql`select id, locked_by from ${sql(store.names.instances)}
      where id in ${sql(ids)}`) as Row[];
    const tokens = new Map(held.map((r) => [String(r.id), String(r.locked_by)]));

    live = order.filter((i) => tokens.get(writes[i]!.id) === writes[i]!.token);

    for (const i of order) if (!live.includes(i)) results[i] = undefined;

    if (live.length === 0) return results;
  }

  const params: unknown[] = [];
  const mysql = store.dialect.name === 'mysql';
  let count = 0;

  for (const i of live) {
    const w = writes[i]!;

    for (const e of w.entries) {
      const row = encodeJournal(w.id, e);

      for (const c of INSERT_COLUMNS) params.push(row[c]);

      if (mysql) params.push(w.id, w.token);

      count++;
    }
  }

  if (store.dialect.name === 'postgres') params.push(writes[0]!.id, writes[0]!.token);

  const result = await sql.unsafe(batchText(store, count), params as never[]);

  if (store.dialect.name === 'postgres') {
    // RETURNING lists the rows this statement wrote: those hold exactly what was given.
    const written = new Set([...result].map((r: Row) => rowKey(writes[0]!.id, r.kind, r.name)));

    for (const i of live) {
      const w = writes[i]!;

      if (w.entries.every((e) => written.has(rowKey(w.id, e.kind, e.name)))) results[i] = w.entries;
    }

    return results;
  }

  const affected = changed(result);

  if (store.dialect.name === 'sqlite') {
    // Every row changed: each holds what was given. Otherwise read back (a finished one stayed).
    if (affected === count) for (const i of live) results[i] = writes[i]!.entries;

    return results;
  }

  // MySQL counts an inserted row once, an updated one twice, one left alone not at all.
  if (count === 1) {
    if (affected > 0) results[live[0]!] = writes[live[0]!]!.entries;

    return results;
  }

  return readBatch(store, sql, writes, live, results);
}

/** MySQL: what a batch left in the journal, and whose lease still holds, in one read. */
async function readBatch(
  store: SqlWorkflowStore,
  sql: SQL,
  writes: JournalWrite[],
  live: number[],
  results: WriteResult[],
): Promise<WriteResult[]> {
  const n = store.names;
  const params: unknown[] = [];

  for (const i of live)
    for (const e of writes[i]!.entries) params.push(writes[i]!.id, e.kind, e.name);

  const tuples = Array.from({ length: params.length / 3 }, () => '(?, ?, ?)').join(', ');
  const rows = (await sql.unsafe(
    `select j.*, i.locked_by as lease from ${n.quote(n.journal)} j
       join ${n.quote(n.instances)} i on i.id = j.instance_id
      where (j.instance_id, j.kind, j.name) in (${tuples})`,
    params as never[],
  )) as Row[];
  const byKey = new Map(rows.map((r) => [rowKey(r.instance_id, r.kind, r.name), r]));

  for (const i of live) {
    const w = writes[i]!;
    const found = w.entries.map((e) => byKey.get(rowKey(w.id, e.kind, e.name)));

    // A missing row was fenced off (a held lease always leaves one); a moved lease is gone.
    if (found.some((r) => r === undefined || String(r.lease) !== w.token)) results[i] = undefined;
    else results[i] = found.map((r) => decodeJournal(r!));
  }

  return results;
}
