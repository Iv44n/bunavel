import { codeOf, type WorkflowDialect } from './dialect.interface';

const TRANSIENT = new Set(['40P01', '40001', '55P03']);

/**
 * Postgres. The store's transactions run at READ COMMITTED whatever the server's default, so
 * a claim's `FOR UPDATE SKIP LOCKED` and the lock rows see each other's commits.
 */
export const postgresDialect: WorkflowDialect = {
  name: 'postgres',
  supportsListen: true,
  skipLocked: 'for update skip locked',
  forUpdate: 'for update',
  forShare: 'for share',

  placeholder: (n) => `$${n}`,

  transaction(sql, fn) {
    return sql.begin('isolation level read committed', (tx) => fn(tx)) as Promise<never>;
  },

  insertIgnore: () => ({ head: 'insert into', tail: 'on conflict do nothing' }),

  upsertTail(conflict, columns, table, guard) {
    const set = columns.map((c) => `${c} = excluded.${c}`).join(', ');

    return `on conflict (${conflict}) do update set ${set}${guard ? ` where not (${table}.${guard})` : ''}`;
  },

  async lockRow(tx, table, key) {
    await tx`insert into ${tx(table)} (lock_key) values (${key})
             on conflict (lock_key) do update set lock_key = excluded.lock_key`;
  },

  withMigrationLock(sql, fn) {
    return sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('bunavel:workflows:migrate'))`;

      return fn(tx);
    }) as Promise<never>;
  },

  isTransient(error) {
    const errno = (error as { errno?: unknown } | null)?.errno;

    return TRANSIENT.has(String(errno)) || TRANSIENT.has(codeOf(error));
  },
};
