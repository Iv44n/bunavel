import type { SQL } from 'bun';
import type { InstanceRecord } from '../interfaces/records.interface';
import { FINAL_STATUSES } from '../workflows.constants';
import { changed, decodeInstance, opt } from './rows';
import type { SqlWorkflowStore } from './sql-workflow-store';

/** @internal A page query (cursor `<created_at>:<id>`, newest first). */
export interface InstanceQuery {
  workflow?: string;
  statuses?: string[];
  version?: number;
  parentId?: string;
  limit: number;
  cursor?: { createdAt: number; id: string };
}

/** @internal Listing, deleting and purging instances: the client's maintenance queries. */
export class AdminStatements {
  constructor(private readonly store: SqlWorkflowStore) {}

  async list(q: InstanceQuery): Promise<InstanceRecord[]> {
    const rows = await this.store.exec((sql) => {
      const where = [sql`1 = 1`];

      if (q.workflow !== undefined) where.push(sql`name = ${q.workflow}`);

      if (q.statuses?.length) where.push(sql`status in ${sql(q.statuses)}`);

      if (q.version !== undefined) where.push(sql`version = ${q.version}`);

      if (q.parentId !== undefined) where.push(sql`parent_id = ${q.parentId}`);

      if (q.cursor)
        where.push(
          sql`(created_at < ${q.cursor.createdAt} or (created_at = ${q.cursor.createdAt} and id < ${q.cursor.id}))`,
        );

      const clause = where.reduce((a, b) => sql`${a} and ${b}`);

      return sql`select * from ${sql(this.store.names.instances)} where ${clause}
        order by created_at desc, id desc limit ${q.limit}`;
    });

    return [...rows].map(decodeInstance);
  }

  async children(parentId: string): Promise<InstanceRecord[]> {
    const rows = await this.store.exec(
      (sql) => sql`select * from ${sql(this.store.names.instances)} where parent_id = ${parentId}
        order by created_at, id`,
    );

    return [...rows].map(decodeInstance);
  }

  /** Delete an instance with its journal, signals and waits. */
  delete(id: string): Promise<boolean> {
    return this.store.transaction(async (tx) => this.deleteOne(tx, id));
  }

  private async deleteOne(tx: SQL, id: string): Promise<boolean> {
    const n = this.store.names;

    await tx`delete from ${tx(n.journal)} where instance_id = ${id}`;
    await tx`delete from ${tx(n.signals)} where target = ${`i:${id}`}`;
    await tx`delete from ${tx(n.waits)} where instance_id = ${id}`;

    return changed(await tx`delete from ${tx(n.instances)} where id = ${id}`) > 0;
  }

  /**
   * Delete finished instances (of `statuses`) that finished before `before`, with their
   * journals, except children whose parent is still unfinished (it may yet read their result);
   * consumed and keyed signals older than that; rate-limit windows past it; and lock rows no
   * transaction holds now (they are recreated on demand).
   */
  async purge(
    before: number,
    statuses: readonly string[] = FINAL_STATUSES,
  ): Promise<{ instances: number; signals: number; rateLimits: number; locks: number }> {
    const n = this.store.names;
    let instances = 0;

    for (;;) {
      const ids = (
        await this.store.exec(
          (sql) => sql`select c.id from ${sql(n.instances)} c
          where c.status in ${sql([...statuses])} and c.finished_at is not null and c.finished_at < ${before}
            and (c.parent_id is null or not exists (
              select 1 from ${sql(n.instances)} p
               where p.id = c.parent_id and p.status in ('pending', 'running', 'suspended', 'compensating')))
          limit 500`,
        )
      ).map((r: { id: string }) => r.id);

      if (ids.length === 0) break;

      await this.store.transaction(async (tx) => {
        // Checked again under lock: one retried meanwhile is no longer finished.
        const still = (
          await tx`select id from ${tx(n.instances)}
            where id in ${tx(ids)} and status in ${tx([...statuses])} and finished_at < ${before}
            ${tx.unsafe(this.store.dialect.forUpdate)}`
        ).map((r: { id: string }) => r.id);

        if (still.length === 0) return;

        await tx`delete from ${tx(n.journal)} where instance_id in ${tx(still)}`;
        await tx`delete from ${tx(n.waits)} where instance_id in ${tx(still)}`;
        await tx`delete from ${tx(n.signals)} where target in ${tx(still.map((id: string) => `i:${id}`))}`;
        instances += changed(await tx`delete from ${tx(n.instances)} where id in ${tx(still)}`);
      });

      if (ids.length < 500) break;
    }

    const signals = changed(
      await this.store.exec(
        (sql) => sql`delete from ${sql(n.signals)} where created_at < ${before}
          and (consumed_at is not null or signal_key is not null)`,
      ),
    );
    const rateLimits = changed(
      await this.store.exec(
        (sql) => sql`delete from ${sql(n.rateLimits)} where window_start < ${before}`,
      ),
    );
    const locks = await this.store.transaction(async (tx) => {
      const keys = (
        await tx`select lock_key from ${tx(n.locks)} limit 1000 ${tx.unsafe(this.store.dialect.skipLocked)}`
      ).map((r: { lock_key: string }) => r.lock_key);

      if (keys.length === 0) return 0;

      return changed(await tx`delete from ${tx(n.locks)} where lock_key in ${tx(keys)}`);
    });

    return { instances, signals, rateLimits, locks };
  }

  /** The earliest time an unleased instance of these workflows comes due (tests' clock jumps). */
  async nextDue(workflows: string[]): Promise<number | undefined> {
    if (workflows.length === 0) return undefined;

    const [row] = await this.store.exec(
      (sql) => sql`select min(available_at) as at from ${sql(this.store.names.instances)}
        where available_at is not null and name in ${sql(workflows)}`,
    );

    return opt(row?.at);
  }
}
