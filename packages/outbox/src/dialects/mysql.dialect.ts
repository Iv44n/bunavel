import type { SQL } from 'bun';
import type { OutboxDialect, OutboxRow } from '../interfaces/outbox-dialect.interface';
import type { TableNames } from '../utils/table-names';

const NOW = 'cast(unix_timestamp(now(3)) * 1000 as signed)';

/** Lock-wait deadlock (1213) and MariaDB's "record has changed since last read" (1020). */
const CONTENTION = new Set([1213, 1020]);
const CLAIM_TRIES = 5;
const BIN = 'collate utf8mb4_bin';

/**
 * MySQL 8 / MariaDB 10.6+ (InnoDB). No `UPDATE ... RETURNING`, so a claim is a short
 * READ COMMITTED transaction on a reserved connection: `SELECT ... FOR UPDATE SKIP LOCKED`
 * (it locks only the outer table's rows, not the per-key subquery's, and MariaDB has no
 * `OF`), then the UPDATE that leases them, then a read of the leased rows. On MariaDB
 * 11.6+ those two statements run with `innodb_snapshot_isolation` off (`SET STATEMENT`,
 * so the session keeps its value), or a locking read of a row committed after the
 * statement began fails with 1020. A claim that still loses a race (1213/1020) is retried.
 * Writers of one key serialize on a row of `<table>_keys`, upserted in their transaction and
 * held until commit. Ids, keys and consumers compare case-sensitively (`utf8mb4_bin`).
 * DDL commits an open transaction on MySQL, so the schema is never created inside one.
 */
export const mysqlDialect: OutboxDialect = {
  name: 'mysql',
  supportsListen: false,

  nowSql: NOW,
  now: (client) => client.unsafe(NOW),

  schema(n: TableNames): string[] {
    const t = n.quote(n.messages);
    const i = n.quote(n.inbox);

    return [
      `create table if not exists ${t} (
  seq bigint not null auto_increment primary key,
  id varchar(64) ${BIN} not null,
  topic varchar(191) not null,
  message_key varchar(191) ${BIN} null,
  payload longtext not null,
  headers text null,
  status varchar(16) not null default 'pending',
  attempts int not null default 0,
  available_at bigint not null,
  locked_until bigint null,
  locked_by varchar(64) ${BIN} null,
  last_error text null,
  dead_reason varchar(16) null,
  created_at bigint not null,
  published_at bigint null,
  failed_at bigint null,
  unique key ${n.quote(`${n.messagesBase}_id_uq`)} (id),
  key ${n.quote(`${n.messagesBase}_due_idx`)} (status, available_at, seq),
  key ${n.quote(`${n.messagesBase}_key_idx`)} (message_key, status, seq),
  key ${n.quote(`${n.messagesBase}_published_idx`)} (status, published_at),
  key ${n.quote(`${n.messagesBase}_dead_idx`)} (status, failed_at)
) engine=InnoDB default charset=utf8mb4`,
      `create table if not exists ${i} (
  consumer varchar(191) ${BIN} not null,
  message_id varchar(64) ${BIN} not null,
  processed_at bigint not null,
  primary key (consumer, message_id),
  key ${n.quote(`${n.inboxBase}_processed_idx`)} (processed_at)
) engine=InnoDB default charset=utf8mb4`,
      `create table if not exists ${n.quote(n.keys)} (
  message_key varchar(191) ${BIN} not null primary key
) engine=InnoDB default charset=utf8mb4`,
    ];
  },

  async claim(sql, n, batch, leaseMs, token): Promise<OutboxRow[]> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await claimOnce(sql, n, batch, leaseMs, token);
      } catch (error) {
        if (attempt >= CLAIM_TRIES || !CONTENTION.has(errnoOf(error))) throw error;
      }
    }
  },

  async lockKeys(tx, n, keys): Promise<void> {
    // One statement: it inserts the row or takes the lock on the existing one. (An
    // `insert ignore` then `select ... for update` deadlocks two writers of a new key.)
    const k = tx(n.keys);

    for (const key of keys)
      await tx`insert into ${k} (message_key) values (${key}) on duplicate key update message_key = message_key`;
  },

  async sweepKeys(sql, n, limit): Promise<number> {
    const k = sql(n.keys);
    const result = await sql`
      delete from ${k}
       where not exists (
         select 1 from ${sql(n.messages)} m
          where m.message_key = ${k}.message_key and m.status = 'pending')
       limit ${limit}`;

    return result.affectedRows;
  },

  async insertInbox(tx, n, consumer, messageId, at): Promise<boolean> {
    // A concurrent insert of the same pair waits on the unique key until the first commits.
    const result = await tx`
      insert ignore into ${tx(n.inbox)} (consumer, message_id, processed_at)
      values (${consumer}, ${messageId}, ${at})`;

    return result.affectedRows === 1;
  },

  async deleteLimited(sql, table, keyColumns, where, limit): Promise<number> {
    // MySQL refuses LIMIT inside an IN subquery, but takes it on a single-table DELETE.
    const result = await sql`
      delete from ${sql(table)} where ${where} order by ${sql.unsafe(keyColumns)} limit ${limit}`;

    return result.affectedRows;
  },
};

async function claimOnce(
  sql: SQL,
  n: TableNames,
  batch: number,
  leaseMs: number,
  token: string,
): Promise<OutboxRow[]> {
  const off = (await hasSnapshotIsolation(sql))
    ? sql.unsafe('set statement innodb_snapshot_isolation = off for')
    : sql.unsafe('');
  const c = await sql.reserve();
  let open = false;

  try {
    // Applies to the next transaction only, so the pooled connection is left as it was.
    // (unsafe: MySQL refuses these in the prepared-statement protocol.)
    await c.unsafe('set transaction isolation level read committed');
    await c.unsafe('start transaction');
    open = true;
    const t = c(n.messages);
    const now = () => c.unsafe(NOW);
    const picked = await c<Array<{ seq: number | string }>>`
      ${off} select m.seq from ${t} m
       where m.status = 'pending'
         and m.available_at <= ${now()}
         and (m.locked_until is null or m.locked_until <= ${now()})
         and (m.message_key is null or not exists (
               select 1 from ${t} p
                where p.message_key = m.message_key and p.status = 'pending' and p.seq < m.seq))
       order by m.seq
       limit ${batch}
       for update skip locked`;
    let rows: OutboxRow[] = [];

    if (picked.length > 0) {
      const seqs = picked.map((r) => r.seq);

      await c`
        ${off} update ${t}
           set locked_until = ${now()} + ${leaseMs}, locked_by = ${token}, attempts = attempts + 1
         where seq in ${c(seqs)}`;
      rows = await c<
        OutboxRow[]
      >`select * from ${t} where seq in ${c(seqs)} and locked_by = ${token}`;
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

const snapshotIsolation = new WeakMap<SQL, Promise<boolean>>();

/** Whether the server has MariaDB's `innodb_snapshot_isolation` (asked once per client). */
function hasSnapshotIsolation(sql: SQL): Promise<boolean> {
  let known = snapshotIsolation.get(sql);

  if (!known) {
    known = sql.unsafe('select @@innodb_snapshot_isolation as v').then(
      () => true,
      (error: unknown) => {
        if (errnoOf(error) === 1193) return false; // unknown system variable: MySQL

        snapshotIsolation.delete(sql); // anything else (a dropped connection): ask again
        throw error;
      },
    );
    snapshotIsolation.set(sql, known);
  }

  return known;
}

function errnoOf(error: unknown): number {
  const e = error as { errno?: unknown } | null;

  return typeof e?.errno === 'number' ? e.errno : -1;
}
