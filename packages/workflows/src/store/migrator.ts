import type { SQL } from 'bun';
import { isDuplicateSchemaObject, MigrationRunner } from '@bunavel/store-kit';
import { WorkflowSchemaError } from '../errors';
import type { WorkflowDialectName } from '../workflows.types';
import { migrations, migrationsTable } from './migrations';
import type { TableNames } from './table-names';

/** The migration lock's names, one per server dialect. */
const LOCK = { postgres: 'bunavel:workflows:migrate', mysql: 'bunavel_workflows_migrate' };

/**
 * @internal The workflow schema's migrations for these tables. Runs take a database-wide lock
 * (an advisory lock on Postgres, `GET_LOCK()` on MySQL, `BEGIN IMMEDIATE` on SQLite), so
 * instances booting together migrate once. MySQL commits DDL at once: a migration cut short
 * leaves its indexes (1061) and columns (1060) behind, which a rerun skips.
 */
export function migrationRunner(dialect: WorkflowDialectName, names: TableNames): MigrationRunner {
  return new MigrationRunner({
    dialect,
    table: names.migrations,
    tableSql: migrationsTable(dialect, names),
    steps: migrations(dialect, names),
    lock: LOCK,
    skip: isDuplicateSchemaObject,
  });
}

/** @internal Apply the migrations not applied yet. */
export async function migrate(sql: SQL, runner: MigrationRunner): Promise<void> {
  try {
    await runner.run(sql);
  } catch (error) {
    throw new WorkflowSchemaError(
      `WorkflowsModule: migrating the workflow tables failed: ${(error as Error)?.message}`,
      { cause: error },
    );
  }
}

/** @internal With `migrate: false`: fail unless the schema is at the latest version. */
export async function checkSchema(sql: SQL, runner: MigrationRunner): Promise<void> {
  const dialect = runner.plan.dialect;
  const latest = runner.latest;
  let fix = `apply SqlWorkflowStore.migrationSql('${dialect}')`;
  let current = 0;

  try {
    current = (await runner.readVersion(sql)) || 0;
  } catch (error) {
    throw new WorkflowSchemaError(
      `WorkflowsModule: the workflow tables are missing and migrate is off: ${fix} (${(error as Error)?.message})`,
      { cause: error },
    );
  }

  fix = `apply SqlWorkflowStore.migrationSql('${dialect}', { from: ${current} })`;

  if (current < latest)
    throw new WorkflowSchemaError(
      `WorkflowsModule: the workflow schema is at version ${current}, this version needs ${latest}; ${fix}`,
    );
}
