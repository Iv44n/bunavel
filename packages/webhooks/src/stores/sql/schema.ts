import {
  bigintType,
  createTableTail,
  IDENTIFIER,
  isSqlDialect,
  MigrationRunner,
  prefixedTable,
  quoteIdentifier,
} from '@bunavel/store-kit';
import { WebhookSchemaError } from '../../errors';

export type WebhookDialectName = 'postgres' | 'mysql' | 'sqlite';

/** The tables of one store, checked. */
export interface WebhookTables {
  readonly endpoints: string;
  readonly messages: string;
  readonly deliveries: string;
  readonly attempts: string;
  readonly migrations: string;
  /** The prefix without a schema, for index names. */
  readonly base: string;
  quote(name: string): string;
}

/** `prefix` is `'bunavel_webhook_'` or `'schema.bunavel_webhook_'` (Postgres only). */
export function webhookTables(
  dialect: WebhookDialectName,
  prefix = 'bunavel_webhook_',
): WebhookTables {
  const parts = typeof prefix === 'string' ? prefix.split('.') : [];
  const schema = parts.length === 2 ? parts[0]! : undefined;
  const base = parts.at(-1) ?? '';

  if (
    parts.length < 1 ||
    parts.length > (dialect === 'postgres' ? 2 : 1) ||
    (schema !== undefined && !IDENTIFIER.test(schema)) ||
    !(base === '' || IDENTIFIER.test(base)) ||
    base.length > 40
  )
    throw new TypeError(
      `webhook store: prefix must be letters, digits and _${dialect === 'postgres' ? ', optionally after "schema."' : ''}, got ${String(prefix)}`,
    );

  const name = (t: string) => prefixedTable(base, t, schema);

  return {
    endpoints: name('endpoints'),
    messages: name('messages'),
    deliveries: name('deliveries'),
    attempts: name('attempts'),
    migrations: name('migrations'),
    base,
    quote: (n) => quoteIdentifier(dialect, n),
  };
}

/** The newest schema version. */
export const LATEST_VERSION = 1;

/** The DDL of each version, oldest first; `create ... if not exists` so a rerun is harmless. */
export function migrations(dialect: WebhookDialectName, t: WebhookTables): string[][] {
  const q = t.quote;
  const idx = (s: string) => q(`${t.base}${s}`);
  const mysql = dialect === 'mysql';
  const id = mysql ? 'varchar(64) collate utf8mb4_bin' : 'varchar(64)';
  const name = mysql ? 'varchar(191) collate utf8mb4_bin' : 'varchar(191)';
  const big = bigintType(dialect);
  const int = dialect === 'sqlite' ? 'integer' : 'int';
  const body = mysql ? 'longtext' : 'text';
  const tail = createTableTail(dialect);
  const keys = (list: string[]) => (mysql ? list.map((k) => `,\n  ${k}`).join('') : '');
  const indexes = (list: Array<[string, string, string]>) =>
    mysql
      ? []
      : list.map(
          ([n, table, cols]) => `create index if not exists ${idx(n)} on ${q(table)} (${cols})`,
        );

  return [
    [
      `create table if not exists ${q(t.migrations)} (
  version ${int} not null primary key,
  applied_at ${big} not null
)${tail}`,
      `create table if not exists ${q(t.endpoints)} (
  id ${id} not null primary key,
  tenant ${name} not null,
  url text not null,
  description text,
  event_types text not null,
  enabled ${int} not null,
  disabled_reason varchar(32),
  disabled_at ${big},
  secret text not null,
  previous_secret text,
  previous_secret_expires_at ${big},
  failing_since ${big},
  paused_until ${big},
  metadata text not null,
  created_at ${big} not null,
  updated_at ${big} not null${keys([`key ${idx('endpoints_tenant_idx')} (tenant, id)`])}
)${tail}`,
      `create table if not exists ${q(t.messages)} (
  id ${id} not null primary key,
  tenant ${name} not null,
  type varchar(191) not null,
  body ${body} not null,
  created_at ${big} not null
)${tail}`,
      `create table if not exists ${q(t.deliveries)} (
  id ${id} not null primary key,
  message_id ${id} not null,
  endpoint_id ${id} not null,
  tenant ${name} not null,
  type varchar(191) not null,
  status varchar(16) not null,
  attempts ${int} not null,
  next_attempt_at ${big},
  locked_until ${big},
  locked_by varchar(64),
  last_status_code ${int},
  last_error text,
  failure_reason varchar(32),
  created_at ${big} not null,
  updated_at ${big} not null,
  completed_at ${big},
  unique (message_id, endpoint_id)${keys([
    `key ${idx('deliveries_due_idx')} (status, next_attempt_at)`,
    `key ${idx('deliveries_tenant_idx')} (tenant, id)`,
    `key ${idx('deliveries_endpoint_idx')} (endpoint_id, status)`,
    `key ${idx('deliveries_completed_idx')} (status, completed_at)`,
  ])}
)${tail}`,
      `create table if not exists ${q(t.attempts)} (
  delivery_id ${id} not null,
  n ${int} not null,
  started_at ${big} not null,
  duration_ms ${int} not null,
  status_code ${int},
  ok ${int} not null,
  error text,
  response text,
  primary key (delivery_id, n)
)${tail}`,
      ...indexes([
        ['endpoints_tenant_idx', t.endpoints, 'tenant, id'],
        ['deliveries_due_idx', t.deliveries, 'status, next_attempt_at'],
        ['deliveries_tenant_idx', t.deliveries, 'tenant, id'],
        ['deliveries_endpoint_idx', t.deliveries, 'endpoint_id, status'],
        ['deliveries_completed_idx', t.deliveries, 'status, completed_at'],
      ]),
    ],
  ];
}

/**
 * The webhook schema's migrations. No lock: every statement is `create ... if not exists` and
 * version rows are inserted ignoring conflicts, so instances booting together can all run them.
 * The first version creates the versions table itself.
 */
export function migrationRunner(dialect: WebhookDialectName, t: WebhookTables): MigrationRunner {
  return new MigrationRunner({
    dialect,
    table: t.migrations,
    steps: migrations(dialect, t).map((statements, i) => ({ version: i + 1, statements })),
    pending: 'after-latest',
    versionErrors: 'any',
    // A concurrent `create ... if not exists` from another instance can fail once.
    retry: () => true,
    statementError: (error) =>
      new WebhookSchemaError(`webhook store: migrating failed: ${(error as Error)?.message}`, {
        cause: error,
      }),
  });
}

/**
 * The DDL of the webhook tables, for your own migrations: every statement ending in `;`,
 * with the version rows the store checks at boot (`migrate: false`).
 */
export function migrationSql(
  dialect: WebhookDialectName,
  options: { prefix?: string } = {},
): string {
  if (!isSqlDialect(dialect))
    throw new TypeError(
      `migrationSql: dialect must be postgres, mysql or sqlite, got ${String(dialect)}`,
    );

  return migrationRunner(dialect, webhookTables(dialect, options.prefix)).script();
}
