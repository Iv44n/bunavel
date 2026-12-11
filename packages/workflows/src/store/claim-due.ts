import type { SQL } from 'bun';
import type { ClaimRequest } from './claims';
import { num } from './rows';
import type { SqlWorkflowStore } from './sql-workflow-store';

/** @internal The claimed workflows (and versions), and the ids left out. */
export function claimFilter(sql: SQL, req: ClaimRequest): SQL.Query<unknown> {
  let filter = sql``;

  req.workflows.forEach((w, i) => {
    const one = sql`(name = ${w.name} and version in ${sql(w.versions)})`;

    filter = i === 0 ? one : sql`${filter} or ${one}`;
  });
  const exclude = req.exclude?.length ? sql`and id not in ${sql(req.exclude)}` : sql``;

  return sql`(${filter}) ${exclude}`;
}

/**
 * @internal `from ... where ... order by` of a claim's due rows matching `where`, in claim order:
 * lowest priority value first (unset counts as 0), then due time. Postgres and SQLite read them
 * through the claim index (or sort; Postgres locks only the rows past its sort). MySQL gets only
 * the listed `priorities` (see {@link eachPriority}).
 */
export function dueRows(
  sql: SQL,
  store: SqlWorkflowStore,
  now: number,
  where: SQL.Query<unknown>,
  priorities?: number[],
): SQL.Query<unknown> {
  const t = sql(store.names.instances);
  const live = sql`(locked_until is null or locked_until <= ${now}) and ${where}`;

  if (priorities === undefined)
    return sql`from ${t} where available_at is not null and available_at <= ${now} and ${live}
      order by coalesce(priority, 0), available_at, id`;

  const index = sql.unsafe(store.names.index('instances_claim_idx'));

  return sql`from ${t} force index (${index})
    where claim_priority in ${sql(priorities)} and available_at <= ${now} and ${live}
    order by claim_priority, available_at, id`;
}

/** @internal Most scans for priorities one claim makes (each for as many rows as it has room for). */
export const MAX_PRIORITY_SCANS = 8;

/** @internal How many rows per row of room a claim reads the priorities of. */
export const PRIORITY_WINDOW = 4;

/**
 * @internal MySQL / MariaDB: `FOR UPDATE SKIP LOCKED` locks rows as the scan reads them, before
 * any sort, and their optimizers often pick the due index and a sort (locking every due row, so
 * concurrent claims came back short) or even a table scan. So a claim forces the claim index,
 * on listed priorities only: `claim_priority in (...) and available_at <= now` is a range per
 * priority, read in claim order (no sort), that stops at the limit and holds no row that isn't
 * due yet, whatever priority sleeping instances have. Unset priority (0) sorts first and is tried
 * without asking; only while room is left does the claim read the priorities of the next
 * claimable rows matching `where` ({@link PRIORITY_WINDOW} per row of room; one scan of the due
 * index with a bounded sort: a plain read that locks nothing and reads only due rows, never
 * sleeping ones), and take from those priorities in one statement, lowest first. While other
 * claims leave it short, it goes on past those priorities, at most {@link MAX_PRIORITY_SCANS}
 * times. `pick(sql, priorities, room)` takes up to `room` rows of those priorities and returns
 * how many.
 */
export async function eachPriority(
  run: <T>(fn: (sql: SQL) => Promise<T>) => Promise<T>,
  store: SqlWorkflowStore,
  now: number,
  where: (sql: SQL) => SQL.Query<unknown>,
  max: number,
  pick: (sql: SQL, priorities: number[], room: number) => Promise<number>,
): Promise<number> {
  let taken = await run((sql) => pick(sql, [0], max));
  const t = store.names.instances;
  const due = store.names.index('instances_due_idx');

  for (let from = 1, scan = 0; taken < max && scan < MAX_PRIORITY_SCANS; scan++) {
    const room = max - taken;
    // The priorities of the next `room * PRIORITY_WINDOW` claimable rows (a bounded sort, no list
    // of them all): wider than one claim needs, so concurrent claims, which all read the same
    // rows (others' locks are invisible to a plain read), spread over more priorities.
    const window = room * PRIORITY_WINDOW;
    const rows = (await run(
      (sql) => sql`select claim_priority as p from ${sql(t)} force index (${sql.unsafe(due)})
        where available_at <= ${now} and claim_priority >= ${from}
          and (locked_until is null or locked_until <= ${now}) and ${where(sql)}
        order by claim_priority limit ${window}`,
    )) as Array<{ p: unknown }>;

    if (rows.length === 0) break;

    const listed = [...new Set(rows.map((r) => num(r.p)))];

    taken += await run((sql) => pick(sql, listed, room));

    // Fewer rows than the window: that was every claimable row there is.
    if (rows.length < window) break;

    // Still short: other claims hold the rest of these priorities. Go on past them.
    from = listed.at(-1)! + 1;
  }

  return taken;
}
