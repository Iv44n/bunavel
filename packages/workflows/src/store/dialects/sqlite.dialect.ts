import { codeOf, ensureBusyTimeout } from '@bunavel/store-kit';
import type { WorkflowDialect } from './dialect.interface';

/**
 * SQLite has one writer at a time, so a claim inside `BEGIN IMMEDIATE` needs no row locks. Bun's
 * SQLite client is one connection: a statement sent while a `sql.begin()` is open on it runs
 * inside that transaction. So every store operation runs in a transaction of its own, which
 * waits for one the app has open instead of joining it.
 */
export const sqliteDialect: WorkflowDialect = {
  name: 'sqlite',
  supportsListen: false,
  skipLocked: '',
  forUpdate: '',
  forShare: '',

  placeholder: () => '?',

  // Another process writing the same file fails statements with SQLITE_BUSY at once unless a
  // busy timeout is set. Keeps one the app chose.
  prepare: ensureBusyTimeout,

  transaction(sql, fn) {
    return sql.begin('immediate', (tx) => fn(tx)) as Promise<never>;
  },

  insertIgnore: () => ({ head: 'insert into', tail: 'on conflict do nothing' }),

  upsertTail(conflict, columns, table, guard) {
    const set = columns.map((c) => `${c} = excluded.${c}`).join(', ');

    return `on conflict (${conflict}) do update set ${set}${guard ? ` where not (${table}.${guard})` : ''}`;
  },

  async lockRow() {
    // One writer at a time already.
  },

  isTransient: (error) => codeOf(error).startsWith('SQLITE_BUSY'),
};
