import type { SQL } from 'bun';
import type { JournalRecord, SignalRecord } from '../interfaces/records.interface';
import { JournalBatcher } from './journal-batcher';
import { consumeInOne, upsertTail } from './journal-upsert';
import { changed, decodeJournal, decodeSignal, encodeJournal } from './rows';
import type { SqlWorkflowStore } from './sql-workflow-store';

/** Signals read per page while looking for one a wait's `match` accepts. */
export const SIGNAL_PAGE = 100;

/**
 * @internal The journal and signal deliveries. Entries are keyed by (instance, kind, name).
 * Every write an execution makes is fenced by its lease token: an execution that lost its lease
 * writes nothing. The check and the write are one statement (see `writeBatch`), shared by the
 * writes made together. A finished entry (`done` or `failed`) is never overwritten, and writers get
 * back what the journal holds, so the first writer's result is the one every execution goes on
 * with.
 */
export class JournalStatements {
  /** Writes made together share a statement (see `JournalBatcher`). */
  private readonly batcher: JournalBatcher;

  constructor(private readonly store: SqlWorkflowStore) {
    this.batcher = new JournalBatcher(store);
  }

  async load(id: string): Promise<JournalRecord[]> {
    const rows = await this.store.exec(
      (sql) => sql`select * from ${sql(this.store.names.journal)}
        where instance_id = ${id} order by started_at, seq`,
    );

    return [...rows].map(decodeJournal);
  }

  /** Lock the instance row and check `token` holds it. */
  async fence(tx: SQL, id: string, token: string): Promise<boolean> {
    const rows = await tx`select id from ${tx(this.store.names.instances)}
      where id = ${id} and locked_by = ${token} ${tx.unsafe(this.store.dialect.forUpdate)}`;

    return rows.length > 0;
  }

  /**
   * Upsert entries under the lease. Resolves the entries as journaled (a `done` one written
   * first by another execution wins), or undefined when `token` no longer holds the instance.
   * Writes made while others are in flight share one statement (group commit).
   */
  write(id: string, token: string, entries: JournalRecord[]): Promise<JournalRecord[] | undefined> {
    if (entries.length === 0) return Promise.resolve([]);

    return this.batcher.write(id, token, entries);
  }

  /**
   * Record a heartbeat's progress for the attempt that follows `attempts` earlier ones: only
   * while the entry is still pending at that count, so a late heartbeat of an attempt that
   * already ended (and was recorded as a retry or a failure) changes nothing. Fenced.
   */
  heartbeat(id: string, token: string, e: JournalRecord): Promise<boolean> {
    return this.store.transaction(async (tx) => {
      if (!(await this.fence(tx, id, token))) return false;

      const n = this.store.names;
      const progress = e.progress === undefined ? null : JSON.stringify(e.progress);
      const [row] = await tx`select state, attempts from ${tx(n.journal)}
        where instance_id = ${id} and kind = ${e.kind} and name = ${e.name}`;

      if (!row) {
        const { head, tail } = this.store.dialect.insertIgnore('instance_id, kind, name');

        await tx`${tx.unsafe(head)} ${tx(n.journal)} ${tx(encodeJournal(id, e))} ${tx.unsafe(tail)}`;

        return true;
      }

      const result = await tx`update ${tx(n.journal)} set progress = ${progress}
        where instance_id = ${id} and kind = ${e.kind} and name = ${e.name}
          and state = 'pending' and attempts = ${e.attempts}`;

      return changed(result) > 0;
    });
  }

  /** @internal An upsert in an open transaction (the caller fences). */
  async upsert(sql: SQL, id: string, e: JournalRecord): Promise<void> {
    const n = this.store.names;

    await sql`insert into ${sql(n.journal)} ${sql(encodeJournal(id, e))} ${sql.unsafe(upsertTail(this.store))}`;
  }

  /**
   * A page of unconsumed signals named `name` for the instance (or for `key`), oldest first,
   * after the cursor of the previous page.
   */
  async pending(
    instanceId: string,
    name: string,
    key: string | null,
    after?: { createdAt: number; id: string },
  ): Promise<SignalRecord[]> {
    const target = key === null ? `i:${instanceId}` : `k:${key}`;
    const rows = await this.store.exec((sql) => {
      const cursor = after
        ? sql`and (created_at > ${after.createdAt} or (created_at = ${after.createdAt} and id > ${after.id}))`
        : sql``;

      return sql`select * from ${sql(this.store.names.signals)}
        where target = ${target} and name = ${name} and consumed_at is null ${cursor}
        order by created_at, id limit ${SIGNAL_PAGE}`;
    });

    return [...rows].map(decodeSignal);
  }

  /**
   * Take a signal and journal its delivery, atomically and under the lease: `taken`, `lost`
   * (another wait took it first) or `fenced` (the lease is gone). Postgres: one statement;
   * elsewhere a transaction whose signal update carries the lease check.
   */
  consume(
    instanceId: string,
    token: string,
    s: SignalRecord,
    entry: JournalRecord,
    now: number,
  ): Promise<'taken' | 'lost' | 'fenced'> {
    if (this.store.dialect.name === 'postgres')
      return this.store.statement((sql) =>
        consumeInOne(this.store, sql, instanceId, token, s, entry, now),
      );

    return this.store.transaction(async (tx) => {
      const n = this.store.names;
      const result =
        await tx`update ${tx(n.signals)} set consumed_by = ${instanceId}, consumed_at = ${now}
        where target = ${s.target} and id = ${s.id} and consumed_at is null
          and exists (select 1 from ${tx(n.instances)} where id = ${instanceId} and locked_by = ${token}
            ${tx.unsafe(this.store.dialect.forShare)})`;

      if (changed(result) === 0)
        return (await this.fence(tx, instanceId, token)) ? 'lost' : 'fenced';

      await this.upsert(tx, instanceId, entry);

      return 'taken';
    });
  }
}
