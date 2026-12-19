import { quoteIdentifier, siblingTable, splitTableName } from '@bunavel/store-kit';
import type { OutboxDialectName } from '../outbox.types';

/** The tables of one outbox, checked and quoted. */
export interface TableNames {
  /** For Bun's `sql(name)` identifier helper (`schema.name` stays dotted). */
  readonly messages: string;
  readonly inbox: string;
  /** MySQL only: one row per message key, locked by writers of that key. */
  readonly keys: string;
  /** The applied schema versions. */
  readonly migrations: string;
  /** Unqualified names, for index names. */
  readonly messagesBase: string;
  readonly inboxBase: string;
  /** Quoted for DDL in the dialect's style. */
  quote(name: string): string;
}

function parts(what: string, name: string, dialect: OutboxDialectName): string[] {
  const max = dialect === 'sqlite' ? 1 : 2;
  const list = splitTableName(name, max, 48);

  if (!list) {
    throw new Error(
      `OutboxModule: ${what} must be ${max === 2 ? '"name" or "schema.name"' : '"name"'} (letters, digits, _), got ${String(name)}`,
    );
  }

  return list;
}

export function checkTableName(what: string, name: string): void {
  parts(what, name, 'postgres');
}

export function tableNames(
  dialect: OutboxDialectName,
  messages: string,
  inbox: string,
): TableNames {
  const m = parts('table', messages, dialect);
  const i = parts('inboxTable', inbox, dialect);

  return {
    messages,
    inbox,
    keys: siblingTable(messages, '_keys'),
    migrations: siblingTable(messages, '_migrations'),
    messagesBase: m.at(-1)!,
    inboxBase: i.at(-1)!,
    quote: (name) => quoteIdentifier(dialect, name),
  };
}
