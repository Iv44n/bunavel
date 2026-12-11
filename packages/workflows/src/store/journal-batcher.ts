import type { JournalRecord } from '../interfaces/records.interface';
import { Batcher, type Batched } from './batcher';
import { MAX_BATCH_ROWS, writeBatch, type JournalWrite } from './journal-batch';
import { readBack } from './journal-upsert';
import type { SqlWorkflowStore } from './sql-workflow-store';

interface PendingWrite extends JournalWrite, Batched<JournalRecord[] | undefined> {}

const keyOf = (id: string, e: JournalRecord) => `${id}\u0000${e.kind}\u0000${e.name}`;

/**
 * @internal Journal writes, group-committed into one fenced statement (`writeBatch`). Each write
 * resolves its entries as journaled, or undefined when its lease is gone.
 *
 * On Postgres and MySQL a statement carries one execution's writes only (branches of a
 * `Promise.all` finishing together), one statement at a time per instance: it share-locks that
 * one instance row, so it can't form a lock cycle with an app transaction that updates two
 * instance rows (a signal sent in a transaction), and an instance waiting on a lock holds up no
 * other. SQLite has no row locks and one writer: every execution's writes share a statement.
 */
export class JournalBatcher extends Batcher<PendingWrite> {
  private readonly shared: boolean;

  constructor(private readonly store: SqlWorkflowStore) {
    super();
    this.shared = store.dialect.name === 'sqlite';
  }

  protected laneOf(p: PendingWrite): string {
    return this.shared ? '' : p.id;
  }

  write(id: string, token: string, entries: JournalRecord[]): Promise<JournalRecord[] | undefined> {
    return new Promise((resolve, reject) => this.enqueue({ id, token, entries, resolve, reject }));
  }

  /** Up to `MAX_BATCH_ROWS` rows, never the same journal row twice; one lease on a server. */
  protected fits(batch: PendingWrite[], next: PendingWrite): boolean {
    if (!this.shared && next.token !== batch[0]!.token) return false;

    let rows = next.entries.length;
    const keys = new Set<string>();

    for (const p of batch) {
      rows += p.entries.length;

      for (const e of p.entries) keys.add(keyOf(p.id, e));
    }

    return rows <= MAX_BATCH_ROWS && !next.entries.some((e) => keys.has(keyOf(next.id, e)));
  }

  protected async flush(batch: PendingWrite[]): Promise<void> {
    const results = await this.store.statement((sql) => writeBatch(this.store, sql, batch));

    await Promise.all(
      batch.map(async (p, i) => {
        const r = results[i];

        if (r !== null) return p.resolve(r);

        try {
          p.resolve(
            await this.store.statement((sql) =>
              readBack(this.store, sql, p.id, p.token, p.entries),
            ),
          );
        } catch (error) {
          p.reject(error);
        }
      }),
    );
  }
}
