import { epochMsSql } from '@bunavel/store-kit';
import type { OutboxDialect, OutboxRow } from '../interfaces/outbox-dialect.interface';
import type { TableNames } from '../utils/table-names';

const NOW = epochMsSql('postgres');

/**
 * Postgres. Claims are one statement: a `FOR UPDATE OF m SKIP LOCKED` CTE picks the due rows
 * no other relay holds, and the UPDATE leases them. Under READ COMMITTED, a row another relay
 * leased and committed meanwhile is re-checked against its new version (EvalPlanQual) and
 * dropped, so two relays never lease one message. Writers of one key serialize on a
 * transaction-scoped advisory lock, so seq order is commit order per key. Times come from
 * `clock_timestamp()`.
 */
export const postgresDialect: OutboxDialect = {
  name: 'postgres',
  supportsListen: true,

  nowSql: NOW,
  now: (client) => client.unsafe(NOW),

  schema(n: TableNames): string[] {
    const t = n.quote(n.messages);
    const i = n.quote(n.inbox);
    const idx = (s: string) => n.quote(`${n.messagesBase}_${s}`);

    return [
      `create table if not exists ${t} (
  seq bigint generated always as identity primary key,
  id varchar(64) not null unique,
  topic varchar(191) not null,
  message_key varchar(191),
  payload text not null,
  headers text,
  status varchar(16) not null default 'pending',
  attempts integer not null default 0,
  available_at bigint not null,
  locked_until bigint,
  locked_by varchar(64),
  last_error text,
  dead_reason varchar(16),
  created_at bigint not null,
  published_at bigint,
  failed_at bigint
)`,
      `create index if not exists ${idx('due_idx')} on ${t} (available_at, seq) where status = 'pending'`,
      `create index if not exists ${idx('key_idx')} on ${t} (message_key, seq) where status = 'pending' and message_key is not null`,
      `create index if not exists ${idx('published_idx')} on ${t} (published_at) where status = 'published'`,
      `create index if not exists ${idx('dead_idx')} on ${t} (failed_at) where status = 'dead'`,
      `create table if not exists ${i} (
  consumer varchar(191) not null,
  message_id varchar(64) not null,
  processed_at bigint not null,
  primary key (consumer, message_id)
)`,
      `create index if not exists ${n.quote(`${n.inboxBase}_processed_idx`)} on ${i} (processed_at)`,
    ];
  },

  async claim(sql, n, batch, leaseMs, token): Promise<OutboxRow[]> {
    const t = sql(n.messages);
    const now = () => sql.unsafe(NOW);

    return sql<OutboxRow[]>`
      with picked as (
        select m.seq from ${t} m
         where m.status = 'pending'
           and m.available_at <= ${now()}
           and (m.locked_until is null or m.locked_until <= ${now()})
           and (m.message_key is null or not exists (
                 select 1 from ${t} p
                  where p.message_key = m.message_key and p.status = 'pending' and p.seq < m.seq))
         order by m.seq
         limit ${batch}
         for update of m skip locked
      )
      update ${t} u
         set locked_until = ${now()} + ${leaseMs}, locked_by = ${token}, attempts = u.attempts + 1
        from picked
       where u.seq = picked.seq
      returning u.*`;
  },

  async lockKeys(tx, n, keys): Promise<void> {
    // Two-key form: (hash of the table, hash of the message key), so another table's keys and
    // other advisory locks in the app rarely share a slot. A collision only serializes more.
    for (const key of keys)
      await tx`select pg_advisory_xact_lock(hashtext(${n.messages}), hashtext(${key}))`;
  },

  async insertInbox(tx, n, consumer, messageId, at): Promise<boolean> {
    // A concurrent insert of the same pair waits for the first transaction: if it commits,
    // this one conflicts (duplicate); if it rolls back, this one inserts.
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
