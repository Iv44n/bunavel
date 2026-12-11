import type { SQL } from 'bun';
import type { WebhookDeliveryStats } from '../../interfaces/delivery.interface';
import type { AttemptRow, DeliveryQuery, DeliveryRow } from '../../interfaces/store.interface';
import { attemptFrom, deliveryFrom, num } from './rows';
import type { WebhookTables } from './schema';

type Raw = Record<string, unknown>;

/** Rows a write statement changed, across adapters. */
export const changed = (r: { affectedRows?: number | null; count?: number | null }): number =>
  Number(r.affectedRows ?? r.count ?? 0);

/** The reads and bulk writes of the delivery log, shared by every dialect. Run prune in a transaction. */

function where(sql: SQL, q: DeliveryQuery): SQL.Query<unknown> {
  if (q.ids !== undefined && q.ids.length === 0) return sql`1 = 0`;

  let w = sql`1 = 1`;

  if (q.tenant !== undefined) w = sql`${w} and tenant = ${q.tenant}`;

  if (q.ids !== undefined) w = sql`${w} and id in ${sql([...q.ids])}`;

  if (q.endpointId !== undefined) w = sql`${w} and endpoint_id = ${q.endpointId}`;

  if (q.status !== undefined) w = sql`${w} and status = ${q.status}`;

  if (q.type !== undefined) w = sql`${w} and type = ${q.type}`;

  if (q.since !== undefined) w = sql`${w} and created_at >= ${q.since}`;

  return w;
}

export async function listDeliveries(
  sql: SQL,
  t: WebhookTables,
  q: DeliveryQuery,
): Promise<DeliveryRow[]> {
  const after = q.after === undefined ? sql`` : sql`and id < ${q.after}`;
  const rows = await sql<Raw[]>`
    select * from ${sql(t.deliveries)} where ${where(sql, q)} ${after}
     order by id desc limit ${q.limit ?? 50}`;

  return rows.map(deliveryFrom);
}

export async function getDelivery(
  sql: SQL,
  t: WebhookTables,
  id: string,
  tenant: string | undefined,
): Promise<DeliveryRow | undefined> {
  const rows = await sql<
    Raw[]
  >`select * from ${sql(t.deliveries)} where ${where(sql, { ids: [id], tenant })}`;

  return rows[0] ? deliveryFrom(rows[0]) : undefined;
}

export async function listAttempts(
  sql: SQL,
  t: WebhookTables,
  deliveryId: string,
): Promise<AttemptRow[]> {
  const rows = await sql<Raw[]>`
    select * from ${sql(t.attempts)} where delivery_id = ${deliveryId} order by n`;

  return rows.map(attemptFrom);
}

export async function retryDeliveries(
  sql: SQL,
  t: WebhookTables,
  q: DeliveryQuery,
  now: number,
): Promise<number> {
  const r = await sql`
    update ${sql(t.deliveries)}
       set status = 'pending', attempts = 0, next_attempt_at = ${now}, failure_reason = null,
           completed_at = null, locked_until = null, locked_by = null, updated_at = ${now}
     where ${where(sql, q)}
       and not (status = 'pending' and locked_until is not null and locked_until > ${now})`;

  return changed(r);
}

export async function deliveryStats(
  sql: SQL,
  t: WebhookTables,
  tenant: string | undefined,
  now: number,
): Promise<WebhookDeliveryStats> {
  const byTenant = tenant === undefined ? sql`1 = 1` : sql`tenant = ${tenant}`;
  const leased = sql`(locked_until is not null and locked_until > ${now})`;
  const due = sql`status = 'pending' and not ${leased} and next_attempt_at <= ${now}`;
  const [r] = await sql<Raw[]>`
    select
      sum(case when status = 'pending' then 1 else 0 end) as pending,
      sum(case when ${due} then 1 else 0 end) as due,
      sum(case when status = 'pending' and ${leased} then 1 else 0 end) as leased,
      sum(case when status = 'succeeded' then 1 else 0 end) as succeeded,
      sum(case when status = 'failed' then 1 else 0 end) as failed,
      min(case when ${due} then next_attempt_at end) as oldest
    from ${sql(t.deliveries)} where ${byTenant}`;
  const n = (v: unknown) => (v === null || v === undefined ? 0 : num(v));
  const oldest = r?.oldest === null || r?.oldest === undefined ? undefined : num(r.oldest);

  return {
    pending: n(r?.pending),
    due: n(r?.due),
    leased: n(r?.leased),
    succeeded: n(r?.succeeded),
    failed: n(r?.failed),
    lagMs: oldest === undefined ? 0 : Math.max(0, now - oldest),
  };
}

export async function pruneDeliveries(
  sql: SQL,
  t: WebhookTables,
  before: number,
  limit: number,
): Promise<number> {
  const d = sql(t.deliveries);
  const rows = await sql<Array<{ id: string }>>`
    select id from ${d}
     where status in ('succeeded', 'failed') and completed_at <= ${before}
     order by completed_at limit ${limit}`;

  if (rows.length === 0) return 0;

  const ids = rows.map((r) => r.id);
  // Re-checked on delete: a delivery requeued (retry) since the select stays, with its log.
  const r = await sql`
    delete from ${d}
     where id in ${sql(ids)} and status in ('succeeded', 'failed') and completed_at <= ${before}`;
  const a = sql(t.attempts);

  await sql`
    delete from ${a}
     where delivery_id in ${sql(ids)}
       and not exists (select 1 from ${d} x where x.id = ${a}.delivery_id)`;
  // Messages no delivery uses. A fan-out racing this re-inserts its message after its
  // deliveries (insertDeliveries), so it never ends up pointing at a deleted one.
  const m = sql(t.messages);

  await sql`
    delete from ${m}
     where created_at <= ${before}
       and not exists (select 1 from ${d} x where x.message_id = ${m}.id)`;

  return changed(r);
}
