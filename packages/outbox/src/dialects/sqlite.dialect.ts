import type { OutboxDialect, OutboxRow } from '../interfaces/outbox-dialect.interface';
import type { TableNames } from '../utils/table-names';

const NOW = "cast(unixepoch('subsec') * 1000 as integer)";

/**
 * SQLite has no row locks: a database has one writer at a time. A claim is a single
 * `UPDATE ... WHERE seq IN (SELECT ... LIMIT n) RETURNING *`, which runs under the write
 * lock from start to end, so two relays (even in two processes on one file) can't lease the
 * same row; the second waits (busy timeout) and then sees the first's lease. Writers are
 * serialized the same way, so per-key commit order needs no extra lock.
 *
 * Bun's SQLite client is a single connection: a statement sent while a `sql.begin()` is
 * open runs inside that transaction. So the store wraps each relay/inbox statement in a
 * transaction of its own (`ownTransactions`), which waits for the app's to finish.
 */
export const sqliteDialect: OutboxDialect = {
  name: 'sqlite',
  supportsListen: false,
  ownTransactions: true,

  nowSql: NOW,
  now: (client) => client.unsafe(NOW),

  schema(n: TableNames): string[] {
    const t = n.quote(n.messages);
    const i = n.quote(n.inbox);
    const idx = (s: string) => n.quote(`${n.messagesBase}_${s}`);

    return [
      `create table if not exists ${t} (
  seq integer primary key autoincrement,
  id text not null unique,
  topic text not null,
  message_key text,
  payload text not null,
  headers text,
  status text not null default 'pending',
  attempts integer not null default 0,
  available_at integer not null,
  locked_until integer,
  locked_by text,
  last_error text,
  dead_reason text,
  created_at integer not null,
  published_at integer,
  failed_at integer
)`,
      `create index if not exists ${idx('due_idx')} on ${t} (available_at, seq) where status = 'pending'`,
      `create index if not exists ${idx('key_idx')} on ${t} (message_key, seq) where status = 'pending' and message_key is not null`,
      `create index if not exists ${idx('published_idx')} on ${t} (published_at) where status = 'published'`,
      `create index if not exists ${idx('dead_idx')} on ${t} (failed_at) where status = 'dead'`,
      `create table if not exists ${i} (
  consumer text not null,
  message_id text not null,
  processed_at integer not null,
  primary key (consumer, message_id)
) without rowid`,
      `create index if not exists ${n.quote(`${n.inboxBase}_processed_idx`)} on ${i} (processed_at)`,
    ];
  },

  async prepare(sql): Promise<void> {
    // A second process writing the same file makes statements fail with SQLITE_BUSY at once
    // unless a busy timeout is set. Keep one the app chose.
    const [row] = await sql<Array<{ timeout: number }>>`pragma busy_timeout`;

    if (!row || Number(row.timeout) === 0) await sql`pragma busy_timeout = 5000`;
  },

  async claim(sql, n, batch, leaseMs, token): Promise<OutboxRow[]> {
    const t = sql(n.messages);
    const now = () => sql.unsafe(NOW);

    return sql<OutboxRow[]>`
      update ${t}
         set locked_until = ${now()} + ${leaseMs}, locked_by = ${token}, attempts = attempts + 1
       where seq in (
         select m.seq from ${t} m
          where m.status = 'pending'
            and m.available_at <= ${now()}
            and (m.locked_until is null or m.locked_until <= ${now()})
            and (m.message_key is null or not exists (
                  select 1 from ${t} p
                   where p.message_key = m.message_key and p.status = 'pending' and p.seq < m.seq))
          order by m.seq
          limit ${batch})
      returning *`;
  },

  async lockKeys(): Promise<void> {
    // One writer at a time already.
  },

  async insertInbox(tx, n, consumer, messageId, at): Promise<boolean> {
    const rows = await tx`
      insert into ${tx(n.inbox)} (consumer, message_id, processed_at)
      values (${consumer}, ${messageId}, ${at})
      on conflict (consumer, message_id) do nothing
      returning 1 as ok`;

    return rows.length > 0;
  },

  async deleteLimited(sql, table, keyColumns, where, limit): Promise<number> {
    const t = sql(table);
    const cols = sql.unsafe(keyColumns);
    const result = await sql`
      delete from ${t} where (${cols}) in (
        select ${cols} from ${t} where ${where} limit ${limit})`;

    return result.affectedRows ?? result.count;
  },
};
