import type { WorkflowDialectName } from '../workflows.types';
import type { TableNames } from './table-names';

/** One schema version: its statements, applied in order, forward only. */
export interface Migration {
  readonly version: number;
  readonly statements: string[];
}

interface Types {
  id: string;
  name: string;
  text: string;
  big: string;
  int: string;
  tail: string;
  /** A partial-index clause, where the database has them. */
  where: (cond: string) => string;
}

function typesOf(dialect: WorkflowDialectName): Types {
  if (dialect === 'mysql') {
    const bin = 'varchar(191) collate utf8mb4_bin';

    return {
      id: bin,
      name: 'varchar(512) collate utf8mb4_bin',
      text: 'longtext',
      big: 'bigint',
      int: 'int',
      tail: ' engine=InnoDB default charset=utf8mb4',
      where: () => '',
    };
  }

  if (dialect === 'sqlite')
    return {
      id: 'text',
      name: 'text',
      text: 'text',
      big: 'integer',
      int: 'integer',
      tail: '',
      where: (c) => ` where ${c}`,
    };

  return {
    id: 'varchar(191)',
    name: 'varchar(512)',
    text: 'text',
    big: 'bigint',
    int: 'integer',
    tail: '',
    where: (c) => ` where ${c}`,
  };
}

/** Every migration of the store's schema, oldest first. */
export function migrations(dialect: WorkflowDialectName, n: TableNames): Migration[] {
  const t = typesOf(dialect);
  const q = n.quote;
  const ix = (suffix: string, table: string, cols: string, cond?: string) =>
    dialect === 'mysql'
      ? `create index ${n.index(suffix)} on ${q(table)} (${cols})`
      : `create index if not exists ${n.index(suffix)} on ${q(table)} (${cols})${cond ? t.where(cond) : ''}`;
  const create = (table: string, body: string) =>
    `create table if not exists ${q(table)} (\n${body}\n)${t.tail}`;
  const v1: string[] = [
    create(
      n.instances,
      `  id ${t.id} not null primary key,
  name ${t.id} not null,
  version ${t.int} not null,
  status varchar(24) not null,
  input ${t.text},
  input_hash varchar(32) not null,
  start_token varchar(64) not null,
  output ${t.text},
  error ${t.text},
  custom_status ${t.text},
  parent_id ${t.id},
  parent_close varchar(16),
  priority ${t.int},
  concurrency_key ${t.id},
  rate_limit_key ${t.id},
  schedule_id ${t.id},
  occurrence_at ${t.big},
  timeout_ms ${t.big},
  deadline_at ${t.big},
  available_at ${t.big},
  locked_by varchar(64),
  locked_until ${t.big},
  executions ${t.int} not null default 0,
  wakes ${t.int} not null default 0,
  cancel_requested varchar(16),
  cancel_reason ${t.text},
  created_at ${t.big} not null,
  updated_at ${t.big} not null,
  started_at ${t.big},
  finished_at ${t.big}`,
    ),
    ix('instances_due_idx', n.instances, 'available_at', 'available_at is not null'),
    ix('instances_parent_idx', n.instances, 'parent_id', 'parent_id is not null'),
    ix('instances_finished_idx', n.instances, 'status, finished_at'),
    ix('instances_limits_idx', n.instances, 'name, concurrency_key, locked_until'),
    ix('instances_name_idx', n.instances, 'name, created_at'),
    create(
      n.journal,
      `  instance_id ${t.id} not null,
  seq ${t.int} not null,
  kind varchar(16) not null,
  name ${t.name} not null,
  state varchar(16) not null,
  result ${t.text},
  error ${t.text},
  attempts ${t.int} not null default 0,
  wake_at ${t.big},
  progress ${t.text},
  started_at ${t.big} not null,
  finished_at ${t.big},
  primary key (instance_id, kind, name)`,
    ),
    create(
      n.signals,
      `  target varchar(200)${dialect === 'mysql' ? ' collate utf8mb4_bin' : ''} not null,
  id ${t.id} not null,
  instance_id ${t.id},
  signal_key ${t.id},
  name ${t.id} not null,
  payload ${t.text},
  token varchar(64) not null,
  created_at ${t.big} not null,
  consumed_by ${t.id},
  consumed_at ${t.big},
  primary key (target, id)`,
    ),
    ix('signals_pending_idx', n.signals, 'target, name, created_at', 'consumed_at is null'),
    ix('signals_created_idx', n.signals, 'created_at'),
    create(
      n.waits,
      `  instance_id ${t.id} not null,
  name ${t.id} not null,
  wait_key ${t.id} not null,
  primary key (instance_id, name, wait_key)`,
    ),
    ix('waits_key_idx', n.waits, 'name, wait_key'),
    create(
      n.schedules,
      `  id ${t.id} not null primary key,
  workflow ${t.id} not null,
  spec ${t.text} not null,
  source varchar(8) not null,
  paused ${t.int} not null default 0,
  next_at ${t.big},
  last_at ${t.big},
  fired ${t.int} not null default 0,
  buffered_at ${t.big},
  last_instance_id varchar(255),
  confirmed_at ${t.big},
  locked_by varchar(64),
  locked_until ${t.big},
  created_at ${t.big} not null,
  updated_at ${t.big} not null`,
    ),
    ix('schedules_next_idx', n.schedules, 'next_at'),
    create(
      n.rateLimits,
      `  workflow ${t.id} not null,
  rl_key ${t.id} not null,
  window_start ${t.big} not null,
  count ${t.int} not null,
  primary key (workflow, rl_key, window_start)`,
    ),
    create(n.locks, `  lock_key ${t.id} not null primary key`),
  ];
  // Leases are renewed and saved by token (`locked_by in (...)`): without an index MySQL scans,
  // and at REPEATABLE READ locks every row it scans.
  const v2 = [ix('instances_lock_idx', n.instances, 'locked_by', 'locked_by is not null')];
  // Due instances in the claim's own order, so a scan can stop at its LIMIT without a sort.
  // MySQL claims force it, one priority at a time (`eachPriority()`), so `FOR UPDATE SKIP
  // LOCKED` locks only the rows returned, not every due row (which left concurrent claims short).
  // Postgres and SQLite planners choose it or not (Postgres locks after its sort anyway). MySQL
  // indexes an expression through a virtual column (MariaDB has no functional indexes), null
  // while `available_at` is. No `locked_until` in it: a lease would then rewrite index entries
  // that concurrent claims hold gap locks on (deadlocks). Two statements: adding the column is
  // instant and the index is built online, which one ALTER can't do.
  const v3 =
    dialect === 'mysql'
      ? [
          `alter table ${q(n.instances)} add column claim_priority int
  as (if(available_at is null, null, coalesce(priority, 0))) virtual`,
          ix('instances_claim_idx', n.instances, 'claim_priority, available_at, id'),
        ]
      : [
          ix(
            'instances_claim_idx',
            n.instances,
            'coalesce(priority, 0), available_at, id',
            'available_at is not null',
          ),
        ];

  return [
    { version: 1, statements: v1 },
    { version: 2, statements: v2 },
    { version: 3, statements: v3 },
  ];
}

/** The migrations table itself (created before any migration runs). */
export function migrationsTable(dialect: WorkflowDialectName, n: TableNames): string {
  const t = typesOf(dialect);

  return `create table if not exists ${n.quote(n.migrations)} (\n  version ${t.int} not null primary key,\n  applied_at ${t.big} not null\n)${t.tail}`;
}
