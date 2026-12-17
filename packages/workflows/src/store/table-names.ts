import type { WorkflowDialectName } from '../workflows.types';

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The store's tables, checked; `quote()` quotes for DDL in the dialect's style. */
export interface TableNames {
  readonly instances: string;
  readonly journal: string;
  readonly signals: string;
  readonly waits: string;
  readonly schedules: string;
  readonly rateLimits: string;
  readonly locks: string;
  readonly migrations: string;
  /** The prefix (for index names). */
  readonly prefix: string;
  /** Unqualified name `table` quoted, or qualified with the schema. */
  quote(name: string): string;
  /** An index name for `suffix`. */
  index(suffix: string): string;
}

const TABLES = [
  'instances',
  'journal',
  'signals',
  'waits',
  'schedules',
  'rate_limits',
  'locks',
  'migrations',
] as const;

/** Validate a prefix (and optional Postgres schema) and build the table names. */
export function tableNames(
  dialect: WorkflowDialectName,
  prefix = 'bunavel_workflow_',
  schema?: string,
): TableNames {
  if (typeof prefix !== 'string' || !(prefix === '' || /^[A-Za-z_][A-Za-z0-9_]*$/.test(prefix)))
    throw new TypeError(
      `WorkflowsModule: store.tablePrefix must be letters, digits and _ (not starting with a digit), got ${String(prefix)}`,
    );

  if (prefix.length > 40)
    throw new RangeError('WorkflowsModule: store.tablePrefix must be at most 40 characters');

  if (schema !== undefined) {
    if (dialect !== 'postgres')
      throw new TypeError('WorkflowsModule: store.schema applies to Postgres only');

    if (!IDENT.test(schema) || schema.length > 63)
      throw new TypeError(`WorkflowsModule: store.schema must be an identifier, got ${schema}`);
  }

  const q = dialect === 'mysql' ? '`' : '"';
  const qualify = (t: string) => (schema ? `${schema}.${prefix}${t}` : `${prefix}${t}`);
  const [instances, journal, signals, waits, schedules, rateLimits, locks, migrations] = TABLES.map(
    qualify,
  ) as [string, string, string, string, string, string, string, string];

  return {
    instances,
    journal,
    signals,
    waits,
    schedules,
    rateLimits,
    locks,
    migrations,
    prefix,
    quote: (name) =>
      name
        .split('.')
        .map((p) => `${q}${p}${q}`)
        .join('.'),
    index: (suffix) => `${q}${prefix}${suffix}${q}`,
  };
}
