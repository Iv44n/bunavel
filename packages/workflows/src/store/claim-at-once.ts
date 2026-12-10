import { decodeClaimed, journalIds, type ClaimedInstance } from './claim-decode';
import type { ClaimRequest } from './claims';
import { decodeInstance } from './rows';
import type { SqlWorkflowStore } from './sql-workflow-store';

type Row = Record<string, unknown>;

/**
 * @internal No limited workflow among those claimed (Postgres, MySQL): pick and lease in ONE
 * statement, without a transaction of its own (`FOR UPDATE SKIP LOCKED` on the due rows, then the
 * update), then read their journals. Each lease token is unique to its execution: on Postgres an
 * md5 of a random per-claim prefix and the instance id (`RETURNING` gives the rows); on MySQL that
 * prefix followed by the md5, so the leased rows are read back by prefix (the `locked_by` index).
 * The locking read sees the latest commit at any isolation level. A fenced write of an earlier
 * holder that was under way held the instance row, so the lease update waited for it and the
 * journal read (after the claim commits) sees it. If that read fails, the leases are handed back.
 */
export async function claimAtOnce(
  store: SqlWorkflowStore,
  req: ClaimRequest,
): Promise<ClaimedInstance[]> {
  const n = store.names;
  const prefix = Bun.randomUUIDv7().replaceAll('-', '');
  const mysql = store.dialect.name === 'mysql';
  const rows = await store.statement(async (sql) => {
    let filter = sql``;
    req.workflows.forEach((w, i) => {
      const one = sql`(name = ${w.name} and version in ${sql(w.versions)})`;
      filter = i === 0 ? one : sql`${filter} or ${one}`;
    });
    const exclude = req.exclude?.length ? sql`and id not in ${sql(req.exclude)}` : sql``;
    const t = sql(n.instances);
    const due = sql`select id from ${t}
         where available_at is not null and available_at <= ${req.now}
           and (locked_until is null or locked_until <= ${req.now})
           and (${filter}) ${exclude}
         order by coalesce(priority, 0), available_at, id
         limit ${req.max}
         for update skip locked`;
    const set = sql`locked_until = ${req.now + req.leaseMs},
          status = case when status in ('pending', 'suspended') then 'running' else status end,
          executions = executions + 1, started_at = coalesce(started_at, ${req.now}),
          updated_at = ${req.now}`;
    if (!mysql)
      return sql`with picked as (${due})
        update ${t} set locked_by = md5(${prefix}::text || ${t}.id), ${set}
          from picked where ${t}.id = picked.id
        returning ${t}.*`;
    // MySQL / MariaDB: the picked ids (a derived table: it can't update a table it selects from)
    // drive the update (`straight_join` fixes the order) by primary key, so it touches only them.
    // Otherwise the server may scan the instances table (small tables) and lock rows SKIP LOCKED
    // never looked at.
    const leased = await sql`update (${due}) picked
      straight_join ${t} i force index (primary) on i.id = picked.id
      set i.locked_by = concat(${prefix}, md5(concat(${prefix}, i.id))), ${set}`;
    return Number(leased.affectedRows ?? leased.count ?? 0) === 0 ? [] : undefined;
  });
  // MySQL read back on its own: a retry of the update would lease more rows.
  if (rows === undefined) return readLeased(store, req, prefix);
  if (rows.length === 0) return [];
  return withJournals(store, req, rows as Row[]);
}

/** MySQL: the rows a claim leased, by their token prefix; on failure the leases are handed back. */
async function readLeased(store: SqlWorkflowStore, req: ClaimRequest, prefix: string) {
  const t = store.names.instances;
  let rows: Row[];
  try {
    rows = (await store.statement(
      (sql) => sql`select * from ${sql(t)} where locked_by like ${`${prefix}%`}`,
    )) as Row[];
  } catch (error) {
    await store
      .statement(
        (
          sql,
        ) => sql`update ${sql(t)} set locked_by = null, locked_until = null, available_at = ${req.now}
          where locked_by like ${`${prefix}%`}`,
      )
      .catch(() => {});
    throw error;
  }
  return withJournals(store, req, rows);
}

async function withJournals(
  store: SqlWorkflowStore,
  req: ClaimRequest,
  rows: Row[],
): Promise<ClaimedInstance[]> {
  const n = store.names;
  const leased = [...rows].map((row: Row) => ({
    id: String(row.id),
    token: String(row.locked_by),
    decode: () => decodeInstance(row),
  }));
  let journal: Row[] | undefined;
  const ids = req.journals ? journalIds(rows) : [];
  if (req.journals) journal = [];
  if (ids.length > 0)
    try {
      journal = (await store.statement(
        (sql) => sql`select * from ${sql(n.journal)} where instance_id in ${sql(ids)}
          order by started_at, seq`,
      )) as Row[];
    } catch (error) {
      // The leases are committed: hand them all back before failing the claim.
      await Promise.all(
        leased.map((l) => store.release(l.token, l.id, req.now, req.now).catch(() => false)),
      );
      throw error;
    }
  return decodeClaimed(leased, journal);
}
