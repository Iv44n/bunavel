import type { ScheduleRecord, ScheduleSpec } from '../interfaces/records.interface';
import { changed, decodeSchedule, num } from './rows';
import type { SqlWorkflowStore } from './sql-workflow-store';

/** @internal What the scheduler writes back after handling a claimed schedule. */
export interface ScheduleProgress {
  nextAt: number | null;
  lastAt: number | null;
  fired: number;
  bufferedAt: number | null;
  lastInstanceId: string | null;
}

/** @internal The schedules table. */
export class ScheduleStatements {
  constructor(private readonly store: SqlWorkflowStore) {}

  private get t() {
    return this.store.names.schedules;
  }

  async get(id: string): Promise<ScheduleRecord | undefined> {
    const rows = await this.store.exec((sql) => sql`select * from ${sql(this.t)} where id = ${id}`);

    return rows[0] ? decodeSchedule(rows[0]) : undefined;
  }

  async list(workflow?: string): Promise<ScheduleRecord[]> {
    const rows = await this.store.exec((sql) =>
      workflow === undefined
        ? sql`select * from ${sql(this.t)} order by id`
        : sql`select * from ${sql(this.t)} where workflow = ${workflow} order by id`,
    );

    return [...rows].map(decodeSchedule);
  }

  /**
   * Create or update a schedule. An unchanged spec keeps its progress (a declared schedule is
   * upserted at every boot); a changed one keeps its count, counts its last occurrence as now
   * (so `missed: 'all'` never backfills times the new spec never had due), and fires again
   * from `nextAt(anchor)`, the anchor being the schedule's creation (as the scheduler counts).
   */
  upsert(
    id: string,
    workflow: string,
    spec: ScheduleSpec,
    source: 'code' | 'api',
    nextAt: (anchor: number) => number | null,
    now: number,
    paused = false,
  ): Promise<'created' | 'updated' | 'unchanged'> {
    const json = JSON.stringify(spec);

    return this.store.transaction(async (tx) => {
      const [row] =
        await tx`select workflow, spec, source, paused, created_at, last_at from ${tx(this.t)} where id = ${id}`;

      if (!row) {
        const { head, tail } = this.store.dialect.insertIgnore('id');

        await tx`${tx.unsafe(head)} ${tx(this.t)} ${tx({
          id,
          workflow,
          spec: json,
          source,
          paused: paused ? 1 : 0,
          next_at: paused ? null : nextAt(now),
          fired: 0,
          confirmed_at: now,
          created_at: now,
          updated_at: now,
        })} ${tx.unsafe(tail)}`;

        return 'created';
      }

      if (row.spec === json && row.workflow === workflow && row.source === source) {
        await tx`update ${tx(this.t)} set confirmed_at = ${now} where id = ${id}`;

        return 'unchanged';
      }

      await tx`update ${tx(this.t)} set ${tx({
        workflow,
        spec: json,
        source,
        next_at: Number(row.paused) === 1 ? null : nextAt(num(row.created_at)),
        last_at: now,
        buffered_at: null,
        // A scheduler holding the row under the old spec loses its lease: its save is refused.
        locked_by: null,
        locked_until: null,
        confirmed_at: now,
        updated_at: now,
      })} where id = ${id}`;

      return 'updated';
    });
  }

  async remove(id: string): Promise<boolean> {
    const result = await this.store.exec((sql) => sql`delete from ${sql(this.t)} where id = ${id}`);

    return changed(result) > 0;
  }

  async setPaused(
    id: string,
    paused: boolean,
    nextAt: number | null,
    now: number,
  ): Promise<boolean> {
    const result = await this.store.exec(
      (sql) => sql`update ${sql(this.t)}
        set paused = ${paused ? 1 : 0}, next_at = ${nextAt}, buffered_at = null, updated_at = ${now}
          ${paused ? sql`` : sql`, last_at = ${now}`}
        where id = ${id}`,
    );

    return changed(result) > 0;
  }

  /** Lease due schedules of `workflows` (and those holding a buffered occurrence). */
  claim(
    token: string,
    now: number,
    leaseMs: number,
    workflows: string[],
    max: number,
  ): Promise<ScheduleRecord[]> {
    if (workflows.length === 0) return Promise.resolve([]);

    return this.claimDue(token, now, leaseMs, workflows, max);
  }

  private async claimDue(
    token: string,
    now: number,
    leaseMs: number,
    workflows: string[],
    max: number,
  ): Promise<ScheduleRecord[]> {
    // Most rounds find nothing due: a plain read says so without a transaction.
    const [due] = await this.store.statement(
      (sql) => sql`select 1 as due from ${sql(this.t)}
         where paused = 0 and workflow in ${sql(workflows)}
           and ((next_at is not null and next_at <= ${now}) or buffered_at is not null)
           and (locked_until is null or locked_until <= ${now})
         limit 1`,
    );

    if (!due) return [];

    return this.store.transaction(async (tx) => {
      const ids = (
        await tx`
        select id from ${tx(this.t)}
         where paused = 0 and workflow in ${tx(workflows)}
           and ((next_at is not null and next_at <= ${now}) or buffered_at is not null)
           and (locked_until is null or locked_until <= ${now})
         order by next_at
         limit ${max}
         ${tx.unsafe(this.store.dialect.skipLocked)}`
      ).map((r: { id: string }) => r.id);

      if (ids.length === 0) return [];

      await tx`update ${tx(this.t)} set locked_by = ${token}, locked_until = ${now + leaseMs}
        where id in ${tx(ids)}`;
      const rows = await tx`select * from ${tx(this.t)} where id in ${tx(ids)}`;

      return [...rows].map(decodeSchedule);
    });
  }

  /** Write back progress and release the lease. False if it was lost. */
  async save(id: string, token: string, p: ScheduleProgress, now: number): Promise<boolean> {
    const result = await this.store.exec(
      (sql) =>
        sql`update ${sql(this.t)} set ${sql({
          next_at: p.nextAt,
          last_at: p.lastAt,
          fired: p.fired,
          buffered_at: p.bufferedAt,
          last_instance_id: p.lastInstanceId,
          locked_by: null,
          locked_until: null,
          updated_at: now,
        })} where id = ${id} and locked_by = ${token}`,
    );

    return changed(result) > 0;
  }

  /** Mark declared schedules as still declared. */
  async confirm(ids: string[], now: number): Promise<void> {
    if (ids.length === 0) return;

    await this.store.exec(
      (sql) => sql`update ${sql(this.t)} set confirmed_at = ${now} where id in ${sql(ids)}`,
    );
  }

  /**
   * Delete declared schedules of `workflows` (the caller's own) no process has confirmed since
   * `before`. A worker never removes schedules of workflows it doesn't register.
   */
  async removeStale(before: number, workflows: string[]): Promise<number> {
    if (workflows.length === 0) return 0;

    const result = await this.store.exec(
      (sql) => sql`delete from ${sql(this.t)}
        where source = 'code' and confirmed_at < ${before} and workflow in ${sql(workflows)}`,
    );

    return changed(result);
  }
}
