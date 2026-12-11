import type { SQL } from 'bun';
import type { WebhookDialectName, WebhookTables } from './schema';

type Raw = Record<string, unknown>;

/** Lock-wait deadlock (1213) and MariaDB's "record has changed since last read" (1020). */
const CONTENTION = new Set([1213, 1020]);

const errnoOf = (error: unknown): number => {
  const e = error as { errno?: unknown } | null;

  return typeof e?.errno === 'number' ? e.errno : -1;
};

/**
 * Lease up to `batch` due deliveries. Postgres: one statement, a `FOR UPDATE SKIP LOCKED`
 * CTE and the UPDATE that leases its rows. SQLite: one `UPDATE ... WHERE id IN (SELECT ...
 * LIMIT n) RETURNING *` under the write lock (the caller runs it in an IMMEDIATE
 * transaction). MySQL: a short READ COMMITTED transaction on a reserved connection, `SELECT
 * ... FOR UPDATE SKIP LOCKED` then the UPDATE, retried when it loses a race.
 */
export async function claimRows(
  dialect: WebhookDialectName,
  sql: SQL,
  t: WebhookTables,
  batch: number,
  leaseMs: number,
  token: string,
  now: number,
): Promise<Raw[]> {
  const d = sql(t.deliveries);
  const until = now + leaseMs;

  if (dialect === 'postgres')
    return sql<Raw[]>`
      with picked as (
        select id from ${d}
         where status = 'pending' and next_attempt_at <= ${now}
           and (locked_until is null or locked_until <= ${now})
         order by next_attempt_at
         limit ${batch}
         for update skip locked)
      update ${d} as x
         set locked_until = ${until}, locked_by = ${token}, attempts = x.attempts + 1
        from picked
       where x.id = picked.id
      returning x.*`;

  if (dialect === 'sqlite')
    return sql<Raw[]>`
      update ${d}
         set locked_until = ${until}, locked_by = ${token}, attempts = attempts + 1
       where id in (
         select id from ${d}
          where status = 'pending' and next_attempt_at <= ${now}
            and (locked_until is null or locked_until <= ${now})
          order by next_attempt_at
          limit ${batch})
      returning *`;

  for (let attempt = 1; ; attempt++) {
    try {
      return await claimMysql(sql, t, batch, until, token, now);
    } catch (error) {
      if (attempt >= 5 || !CONTENTION.has(errnoOf(error))) throw error;
    }
  }
}

async function claimMysql(
  sql: SQL,
  t: WebhookTables,
  batch: number,
  until: number,
  token: string,
  now: number,
): Promise<Raw[]> {
  const c = await sql.reserve();
  let open = false;

  try {
    // Applies to the next transaction only. (unsafe: refused as a prepared statement.)
    await c.unsafe('set transaction isolation level read committed');
    await c.unsafe('start transaction');
    open = true;
    const d = c(t.deliveries);
    const picked = await c<Array<{ id: string }>>`
      select id from ${d}
       where status = 'pending' and next_attempt_at <= ${now}
         and (locked_until is null or locked_until <= ${now})
       order by next_attempt_at
       limit ${batch}
       for update skip locked`;
    let rows: Raw[] = [];

    if (picked.length > 0) {
      const ids = picked.map((r) => r.id);

      await c`
        update ${d} set locked_until = ${until}, locked_by = ${token}, attempts = attempts + 1
         where id in ${c(ids)}`;
      rows = await c<Raw[]>`select * from ${d} where id in ${c(ids)} and locked_by = ${token}`;
    }

    await c.unsafe('commit');
    open = false;

    return rows;
  } catch (error) {
    if (open) await c.unsafe('rollback').catch(() => {});

    throw error;
  } finally {
    c.release();
  }
}
