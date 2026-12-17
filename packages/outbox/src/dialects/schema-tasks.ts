import type { SQL } from 'bun';
import type { OutboxDialect } from '../interfaces/outbox-dialect.interface';
import { DEFAULT_INBOX_TABLE, DEFAULT_TABLE } from '../outbox.constants';
import type {
  OutboxSchemaOptions,
  OutboxSchemaStatus,
  OutboxTableStatus,
} from '../interfaces/outbox-schema.interface';
import type { OutboxDialectName } from '../outbox.types';
import { num } from '../utils/rows';
import { tableNames, type TableNames } from '../utils/table-names';
import { dialectNamed, dialectOf } from './create-dialect';

/**
 * The schema's upgrade steps, in order: entry `v - 1` takes a database from version `v - 1` to
 * `v`, and a released entry never changes. The dialect's `schema()` is something else: the
 * whole latest schema, every statement `create ... if not exists`, used to recreate a table
 * that went missing. While there is one version they are the same statements; a version 2
 * freezes version 1's statements here as their own list and changes `schema()`.
 */
export function migrations(dialect: OutboxDialect, names: TableNames): string[][] {
  return [dialect.schema(names)];
}

/** The newest schema version. */
export const LATEST_VERSION = 1;

/**
 * @internal The `bunavel outbox migrate` command for these table names: the flags appear
 * only for names that differ from the defaults.
 */
export function migrateCommand(table: string, inboxTable: string): string {
  return [
    'bunavel outbox migrate',
    table === DEFAULT_TABLE ? '' : ` --table ${table}`,
    inboxTable === DEFAULT_INBOX_TABLE ? '' : ` --inbox-table ${inboxTable}`,
  ].join('');
}

/** @internal The dialect and checked table names of `sql` for these options. */
export function schemaTarget(
  sql: SQL,
  options: OutboxSchemaOptions = {},
): { dialect: OutboxDialect; names: TableNames } {
  const dialect = dialectOf(sql);
  const names = tableNames(
    dialect.name,
    options.table ?? DEFAULT_TABLE,
    options.inboxTable ?? DEFAULT_INBOX_TABLE,
  );

  return { dialect, names };
}

/** @internal The DDL of the table that records applied versions. */
export function migrationsTableSql(dialect: OutboxDialect, names: TableNames): string {
  const big = dialect.name === 'sqlite' ? 'integer' : 'bigint';
  const tail = dialect.name === 'mysql' ? ' engine=InnoDB default charset=utf8mb4' : '';

  return `create table if not exists ${names.quote(names.migrations)} (
  version integer not null primary key,
  applied_at ${big} not null
)${tail}`;
}

/**
 * @internal Record `version` as applied, at the database's clock (a no-op when another
 * instance already did).
 */
export function recordVersionSql(
  dialect: OutboxDialect,
  names: TableNames,
  version: number,
): string {
  const t = names.quote(names.migrations);
  const at = dialect.nowSql;

  return dialect.name === 'mysql'
    ? `insert ignore into ${t} (version, applied_at) values (${version}, ${at})`
    : `insert into ${t} (version, applied_at) values (${version}, ${at}) on conflict (version) do nothing`;
}

/** A "table doesn't exist" error from Postgres, MySQL/MariaDB or SQLite. */
function isMissingTable(error: unknown): boolean {
  const e = error as { errno?: unknown; code?: unknown; message?: unknown };

  return (
    e?.errno === '42P01' ||
    e?.errno === 1146 ||
    e?.code === 'ER_NO_SUCH_TABLE' ||
    /no such table/i.test(String(e?.message ?? ''))
  );
}

/**
 * @internal The applied version, 0 when the migrations table is missing or empty. Any other
 * error (no permission, a lost connection) is thrown, never read as version 0.
 */
export async function schemaVersion(sql: SQL, names: TableNames): Promise<number> {
  try {
    const [row] = await sql<Array<{ v: number | string | null }>>`
      select max(version) as v from ${sql(names.migrations)}`;

    return row?.v === null || row?.v === undefined ? 0 : num(row.v);
  } catch (error) {
    if (isMissingTable(error)) return 0;

    throw error;
  }
}

/**
 * @internal Apply every version after the recorded one. Each statement is
 * `create ... if not exists` and versions are recorded ignoring conflicts, so instances
 * booting together can all run it. Resolves the versions applied.
 */
export async function applyMigrations(
  sql: SQL,
  dialect: OutboxDialect,
  names: TableNames,
): Promise<{ applied: number[]; created: string[] }> {
  // Connect once first: a wrong password or an unreachable host fails at once, not retried.
  await sql`select 1`;
  await retrying(() => sql.unsafe(migrationsTableSql(dialect, names)));

  const from = await schemaVersion(sql, names);
  const all = migrations(dialect, names);
  const applied: number[] = [];

  for (let v = from + 1; v <= LATEST_VERSION; v++) {
    for (const statement of all[v - 1]!) await retrying(() => sql.unsafe(statement));

    await sql.unsafe(recordVersionSql(dialect, names, v));
    applied.push(v);
  }

  // A table dropped since (a dev reset) or another inbox table name: the version record alone
  // can't tell. The dialect's schema() is always the whole latest schema, and every statement
  // in it is `create ... if not exists`, so running it again creates only what is missing.
  const missing = (await probeSchema(sql, dialect, names)).filter((t) => !t.ok);

  if (missing.length === 0) return { applied, created: [] };

  for (const statement of dialect.schema(names)) await retrying(() => sql.unsafe(statement));

  // What create-if-not-exists can't fix (a missing column, no permission) is an error, not a
  // migrate that reports success while status keeps failing.
  const still = (await probeSchema(sql, dialect, names)).find((t) => !t.ok);

  if (still)
    throw new Error(
      `the outbox table ${still.name} is still unusable after migrating: ${still.error}`,
    );

  return { applied, created: missing.map((t) => t.name) };
}

/** Postgres errors a concurrent `create ... if not exists` from another instance can raise. */
const CREATE_RACE = new Set(['23505', '42P07', '42710']);

/** Retry a DDL statement that lost a creation race to another instance; throw anything else. */
async function retrying(fn: () => Promise<unknown>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await fn();

      return;
    } catch (error) {
      if (attempt >= 5 || !CREATE_RACE.has(String((error as { errno?: unknown })?.errno)))
        throw error;

      await Bun.sleep(20 * attempt);
    }
  }
}

/** @internal Probe each table for the columns the outbox uses. */
export async function probeSchema(
  sql: SQL,
  dialect: OutboxDialect,
  names: TableNames,
): Promise<OutboxTableStatus[]> {
  const probes: Array<[string, () => Promise<unknown>]> = [
    [
      names.messages,
      () => sql`select seq, id, topic, message_key, payload, headers, status, attempts,
                       available_at, locked_until, locked_by, last_error, dead_reason,
                       created_at, published_at, failed_at
                  from ${sql(names.messages)} where 1 = 0`,
    ],
    [
      names.inbox,
      () => sql`select consumer, message_id, processed_at from ${sql(names.inbox)} where 1 = 0`,
    ],
  ];

  if (dialect.name === 'mysql')
    probes.push([names.keys, () => sql`select message_key from ${sql(names.keys)} where 1 = 0`]);

  const tables: OutboxTableStatus[] = [];

  for (const [name, probe] of probes) {
    try {
      await probe();
      tables.push({ name, ok: true });
    } catch (error) {
      tables.push({ name, ok: false, error: (error as Error)?.message ?? String(error) });
    }
  }

  return tables;
}

/**
 * Bring the outbox tables on `sql` (a Bun SQL client) to the latest schema version: what
 * `bunavel outbox migrate` runs. Safe to repeat and to run from several instances at once.
 * Pass the same `table` / `inboxTable` as OutboxModule. Resolves the versions it applied
 * (none when already up to date) and the version the database is at.
 */
export async function migrateOutboxSchema(
  sql: SQL,
  options: OutboxSchemaOptions = {},
): Promise<{ dialect: OutboxDialectName; applied: number[]; created: string[]; version: number }> {
  const { dialect, names } = schemaTarget(sql, options);

  await dialect.prepare?.(sql);

  const { applied, created } = await applyMigrations(sql, dialect, names);

  return { dialect: dialect.name, applied, created, version: await schemaVersion(sql, names) };
}

/**
 * The schema version and tables of the outbox on `sql`: what `bunavel outbox status`
 * reports. Never changes the database.
 */
export async function outboxSchemaStatus(
  sql: SQL,
  options: OutboxSchemaOptions = {},
): Promise<OutboxSchemaStatus> {
  const { dialect, names } = schemaTarget(sql, options);

  await dialect.prepare?.(sql);
  // Connect first: a refused login or a missing database is an error, not missing tables.
  await sql`select 1`;

  const version = await schemaVersion(sql, names);
  const tables = await probeSchema(sql, dialect, names);

  return {
    dialect: dialect.name,
    version,
    latest: LATEST_VERSION,
    upToDate: version >= LATEST_VERSION && tables.every((t) => t.ok),
    tables,
  };
}

/**
 * The DDL of the outbox tables for your migrations, one statement per line group, ending in
 * `;`. Pass the same `table` / `inboxTable` as OutboxModule.
 */
export function outboxSchemaSql(
  dialect: OutboxDialectName,
  options: { table?: string; inboxTable?: string } = {},
): string {
  const d = dialectNamed(dialect);

  if (!d)
    throw new Error(
      `outboxSchemaSql: dialect must be postgres, mysql or sqlite, got ${String(dialect)}`,
    );

  const names = tableNames(
    dialect,
    options.table ?? DEFAULT_TABLE,
    options.inboxTable ?? DEFAULT_INBOX_TABLE,
  );

  // The same steps as `bunavel outbox migrate`: every version's DDL, then the version record,
  // so a schema applied from this passes OutboxModule's boot check.
  return [
    migrationsTableSql(d, names),
    ...migrations(d, names).flat(),
    recordVersionSql(d, names, LATEST_VERSION),
  ]
    .map((s) => `${s};`)
    .join('\n');
}
