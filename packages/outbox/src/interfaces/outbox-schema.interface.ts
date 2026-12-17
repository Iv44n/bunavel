import type { OutboxDialectName } from '../outbox.types';

/** The table names of an outbox, as given to OutboxModule. */
export interface OutboxSchemaOptions {
  /** Default `'bunavel_outbox_messages'`. */
  table?: string;
  /** Default `'bunavel_outbox_inbox'`. */
  inboxTable?: string;
}

/** One outbox table: whether it exists with every column the outbox reads and writes. */
export interface OutboxTableStatus {
  name: string;
  ok: boolean;
  /** The database's error when `ok` is false. */
  error?: string;
}

/** What `outboxSchemaStatus()` found. */
export interface OutboxSchemaStatus {
  dialect: OutboxDialectName;
  /** The applied schema version, 0 when none is recorded. */
  version: number;
  /** The version this bunavel needs. */
  latest: number;
  /** At the latest version, with every table and column in place. */
  upToDate: boolean;
  tables: OutboxTableStatus[];
}
