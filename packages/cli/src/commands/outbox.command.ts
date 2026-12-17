import { SQL } from 'bun';
import { usageHint, UsageError } from '../help/errors';
import { didYouMean } from '../help/suggest';
import type { Command, CommandInput } from '../interfaces/command.interface';
import { c, CliError, log } from '../utils/logger';
import { COMMAND_HEADERS } from './command.registry';

const ACTIONS = ['migrate', 'status', 'sql'] as const;
const DIALECTS = ['postgres', 'mysql', 'sqlite'] as const;

type Action = (typeof ACTIONS)[number];
type Dialect = (typeof DIALECTS)[number];

export const outboxCommand: Command = {
  ...COMMAND_HEADERS.outbox,
  description:
    'Manage the transactional outbox tables (bunavel/outbox). "migrate" applies the schema ' +
    'versions the database is missing (safe to repeat), for a deploy step: OutboxModule only ' +
    'migrates by itself outside production. "status" shows the schema version and tables and ' +
    'exits 1 when they are behind, for CI. "sql" prints the DDL for your own migration tool.',
  arguments: [
    { name: 'action', description: ACTIONS.join(', '), required: true, complete: ACTIONS },
  ],
  options: {
    url: {
      type: 'string',
      description: 'Database URL: postgres://, mysql://, mariadb:// or sqlite:// (migrate, status)',
      default: '$DATABASE_URL',
      valueName: 'url',
      complete: 'none',
    },
    dialect: {
      type: 'string',
      description: 'The database the DDL is for (sql)',
      default: 'postgres',
      choices: DIALECTS,
    },
    table: {
      type: 'string',
      description: "Message table, as OutboxModule's table option",
      default: 'bunavel_outbox_messages',
      valueName: 'name',
      complete: 'none',
    },
    'inbox-table': {
      type: 'string',
      description: "Inbox table, as OutboxModule's inboxTable option",
      default: 'bunavel_outbox_inbox',
      valueName: 'name',
      complete: 'none',
    },
  },
  examples: [
    { command: 'bunavel outbox migrate', description: 'Create the tables on $DATABASE_URL' },
    { command: 'bunavel outbox status', description: 'Exit 1 when they are missing (CI)' },
    {
      command: 'bunavel outbox sql --dialect mysql > migrations/0007_outbox.sql',
      description: 'Save the DDL for your own migrations',
    },
  ],
  async run(input) {
    const action = parseAction(input);
    const tables = {
      table: input.values.table as string | undefined,
      inboxTable: input.values['inbox-table'] as string | undefined,
    };
    // Lazily: only this command needs the outbox (and its database code).
    const outbox = await import('@bunavel/outbox');

    if (action !== 'sql' && input.values.dialect !== undefined)
      throw new UsageError(
        `--dialect is for "sql"; ${action} reads the database from the URL.`,
        usageHint(outboxCommand),
      );

    const url = action === 'sql' ? undefined : databaseUrl(input);
    const dialect: Dialect =
      action === 'sql'
        ? ((input.values.dialect as Dialect | undefined) ?? 'postgres')
        : dialectOf(url!);
    // Check the table names before touching a database: a bad name is a usage mistake.
    let ddl: string;

    try {
      ddl = outbox.outboxSchemaSql(dialect, tables);
    } catch (error) {
      throw new UsageError(
        (error as Error).message.replace(/^outboxSchemaSql: |^OutboxModule: /, ''),
        usageHint(outboxCommand),
      );
    }

    if (action === 'sql') {
      log.data(ddl);

      return 0;
    }

    // status only reads: a mistyped SQLite path must not leave an empty database behind.
    const readOnly = dialect === 'sqlite' && action === 'status';
    const sql = connect(url!, readOnly);

    try {
      if (action === 'migrate') {
        const { applied, created, version } = await outbox.migrateOutboxSchema(sql, tables);

        if (applied.length > 0)
          log.success(
            `Applied outbox schema version${applied.length > 1 ? 's' : ''} ${applied.join(', ')} (${dialect}).`,
          );
        else if (created.length > 0)
          log.success(
            `Created the missing outbox table${created.length > 1 ? 's' : ''} ${created.join(', ')} (${dialect}).`,
          );
        else log.success(`Outbox tables are already at schema version ${version} (${dialect}).`);

        return 0;
      }

      const status = await outbox.outboxSchemaStatus(sql, tables);

      for (const t of status.tables)
        log.info(
          t.ok
            ? `  ${c.green('ok')}       ${t.name}`
            : `  ${c.red('missing')}  ${t.name}  ${c.dim(t.error ?? '')}`,
        );

      log.info(
        `  schema version ${status.version} of ${status.latest}` +
          (status.version < status.latest ? c.dim(' (migrate applies the rest)') : ''),
      );

      if (status.upToDate) {
        log.success(`Outbox tables are up to date (${status.dialect}).`);

        return 0;
      }

      log.error(
        `Outbox tables are missing or out of date. Run: bunavel outbox migrate${tableFlags(tables)}`,
      );

      return 1;
    } catch (error) {
      if (error instanceof CliError) throw error;

      const message = (error as Error)?.message ?? String(error);

      if (readOnly && /unable to open database file/i.test(message))
        throw new CliError('No SQLite database at that path (status never creates one).');

      throw new CliError(`Database error: ${message}`);
    } finally {
      await sql.close();
    }
  },
};

function parseAction({ positionals }: CommandInput): Action {
  const [given, extra] = positionals;

  if (given === undefined)
    throw new UsageError(`Name an action: ${ACTIONS.join(', ')}.`, usageHint(outboxCommand));

  if (extra !== undefined)
    throw new UsageError(`Unexpected argument "${extra}".`, usageHint(outboxCommand));

  if (!(ACTIONS as readonly string[]).includes(given))
    throw new UsageError(
      `Unknown action "${given}".${didYouMean(given, ACTIONS)} Actions: ${ACTIONS.join(', ')}.`,
      usageHint(outboxCommand),
    );

  return given as Action;
}

/** --url, else DATABASE_URL. Never printed: it usually holds a password. */
function databaseUrl(input: CommandInput): string {
  const url = (input.values.url as string | undefined) ?? process.env.DATABASE_URL;

  if (!url) throw new CliError('No database: pass --url or set DATABASE_URL.');

  return url;
}

/** The dialect a database URL's scheme names. */
function dialectOf(url: string): Dialect {
  const scheme = /^([a-z]+):/i.exec(url)?.[1]?.toLowerCase();

  if (scheme === 'postgres' || scheme === 'postgresql') return 'postgres';

  if (scheme === 'mysql' || scheme === 'mariadb') return 'mysql';

  if (scheme === 'sqlite' || scheme === 'file') return 'sqlite';

  throw new CliError(
    'Unsupported database URL: use postgres://, mysql://, mariadb:// or sqlite:// (or file:).',
  );
}

/** `--table` / `--inbox-table` as given, for the command a message suggests. */
function tableFlags(tables: { table?: string; inboxTable?: string }): string {
  return (
    (tables.table ? ` --table ${tables.table}` : '') +
    (tables.inboxTable ? ` --inbox-table ${tables.inboxTable}` : '')
  );
}

/** A Bun SQL client for the URL; `readOnly` opens a SQLite file read-only, never creating it. */
function connect(url: string, readOnly: boolean): SQL {
  try {
    return readOnly ? new SQL(url, { readonly: true }) : new SQL(url);
  } catch (error) {
    throw new CliError(`Could not use the database URL: ${(error as Error).message}`);
  }
}
