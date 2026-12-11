import { errnoOf, type WorkflowDialect } from './dialect.interface';

/** Deadlock (1213), lock wait timeout (1205), MariaDB's "record has changed" (1020). */
const TRANSIENT = new Set([1213, 1205, 1020]);

/**
 * MySQL 8.4+ (InnoDB). No `RETURNING`, so the store reads back what it wrote. Its own
 * transactions run at READ COMMITTED on a reserved connection (set for that transaction only,
 * so the pooled connection is left as it was); your transactions keep their level.
 */
export const mysqlDialect: WorkflowDialect = {
  name: 'mysql',
  supportsListen: false,
  skipLocked: 'for update skip locked',
  forUpdate: 'for update',
  forShare: 'lock in share mode',

  placeholder: () => '?',

  async transaction(sql, fn) {
    const c = await sql.reserve();
    let open = false;

    try {
      // unsafe: MySQL refuses these in the prepared-statement protocol.
      await c.unsafe('set transaction isolation level read committed');
      await c.unsafe('start transaction');
      open = true;
      const result = await fn(c);

      await c.unsafe('commit');
      open = false;

      return result;
    } catch (error) {
      if (open) await c.unsafe('rollback').catch(() => {});

      throw error;
    } finally {
      c.release();
    }
  },

  insertIgnore: () => ({ head: 'insert ignore into', tail: '' }),

  upsertTail(_conflict, columns, table, guard) {
    // Assignments run left to right and see earlier ones: the guard's columns go last. Columns
    // are qualified: an `insert ... select` may join tables with the same column names.
    const ordered = [...columns].sort((a, b) => Number(a === 'state') - Number(b === 'state'));
    const set = ordered
      .map((c) =>
        guard
          ? `${table}.${c} = if(${table}.${guard}, ${table}.${c}, values(${c}))`
          : `${table}.${c} = values(${c})`,
      )
      .join(', ');

    return `on duplicate key update ${set}`;
  },

  async lockRow(tx, table, key) {
    await tx`insert into ${tx(table)} (lock_key) values (${key})
             on duplicate key update lock_key = lock_key`;
  },

  async withMigrationLock(sql, fn) {
    const c = await sql.reserve();

    try {
      const [row] = await c<
        Array<{ ok: number | null }>
      >`select get_lock('bunavel_workflows_migrate', 60) as ok`;

      if (Number(row?.ok) !== 1) throw new Error('timed out waiting for the migration lock');

      try {
        return await fn(c);
      } finally {
        await c`select release_lock('bunavel_workflows_migrate')`.catch(() => {});
      }
    } finally {
      c.release();
    }
  },

  isTransient: (error) => TRANSIENT.has(errnoOf(error)),
};
