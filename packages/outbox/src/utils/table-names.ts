import type { OutboxDialectName } from '../outbox.types';

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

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
  const list = typeof name === 'string' ? name.split('.') : [];
  const max = dialect === 'sqlite' ? 1 : 2;

  if (list.length < 1 || list.length > max || !list.every((p) => IDENT.test(p) && p.length <= 48)) {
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
  const q = dialect === 'mysql' ? '`' : '"';

  return {
    messages,
    inbox,
    keys: [...m.slice(0, -1), `${m.at(-1)!}_keys`].join('.'),
    migrations: [...m.slice(0, -1), `${m.at(-1)!}_migrations`].join('.'),
    messagesBase: m.at(-1)!,
    inboxBase: i.at(-1)!,
    quote: (name) =>
      name
        .split('.')
        .map((p) => `${q}${p}${q}`)
        .join('.'),
  };
}
