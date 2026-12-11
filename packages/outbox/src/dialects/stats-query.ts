import type { SQL } from 'bun';
import type { OutboxDialect } from '../interfaces/outbox-dialect.interface';
import type { OutboxStats } from '../interfaces/outbox-stats.interface';
import type { TableNames } from '../utils/table-names';

type StatsRow = Record<
  'pending' | 'ready' | 'in_flight' | 'dead' | 'oldest' | 'due' | 'now',
  unknown
>;

/** @internal The backlog numbers in one aggregate query over pending and dead rows. */
export async function readStats(
  sql: SQL,
  dialect: OutboxDialect,
  names: TableNames,
): Promise<OutboxStats> {
  const now = () => dialect.now(sql);
  const due = () => sql`status = 'pending' and available_at <= ${now()}`;
  const ready = () => sql`${due()} and (locked_until is null or locked_until <= ${now()})`;
  const [row] = await sql<StatsRow[]>`
    select
      coalesce(sum(case when status = 'pending' then 1 else 0 end), 0) as pending,
      coalesce(sum(case when ${ready()} then 1 else 0 end), 0) as ready,
      coalesce(sum(case when status = 'pending' and locked_until > ${now()} then 1 else 0 end), 0) as in_flight,
      coalesce(sum(case when status = 'dead' then 1 else 0 end), 0) as dead,
      min(case when ${due()} then created_at end) as oldest,
      min(case when ${ready()} then available_at end) as due,
      ${now()} as now
    from ${sql(names.messages)}
    where status in ('pending', 'dead')`;
  const at = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const nowMs = at(row?.now) ?? Date.now();
  const oldest = at(row?.oldest);
  const dueAt = at(row?.due);

  return {
    pending: Number(row?.pending ?? 0),
    ready: Number(row?.ready ?? 0),
    inFlight: Number(row?.in_flight ?? 0),
    dead: Number(row?.dead ?? 0),
    oldestPendingAgeMs: oldest === null ? null : Math.max(0, nowMs - oldest),
    lagMs: dueAt === null ? 0 : Math.max(0, nowMs - dueAt),
  };
}
