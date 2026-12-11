import type { SQL } from 'bun';
import { WorkflowSchemaError } from '../errors';
import type { WorkflowDialect } from './dialects/dialect.interface';
import { migrations, migrationsTable } from './migrations';
import { num } from './rows';
import type { TableNames } from './table-names';

/**
 * @internal Apply the migrations not applied yet, under a database-wide lock (an advisory lock
 * on Postgres, `GET_LOCK()` on MySQL, `BEGIN IMMEDIATE` on SQLite), so instances booting
 * together migrate once.
 */
export async function migrate(
  sql: SQL,
  dialect: WorkflowDialect,
  names: TableNames,
): Promise<void> {
  try {
    await dialect.withMigrationLock(sql, async (tx) => {
      await tx.unsafe(migrationsTable(dialect.name, names));
      const done = new Set(
        (await tx`select version from ${tx(names.migrations)}`).map((r: { version: unknown }) =>
          num(r.version),
        ),
      );

      for (const m of migrations(dialect.name, names)) {
        if (done.has(m.version)) continue;

        for (const statement of m.statements) {
          try {
            await tx.unsafe(statement);
          } catch (error) {
            // MySQL commits DDL at once: a migration cut short leaves its indexes (1061) and
            // columns (1060) behind.
            const errno = (error as { errno?: unknown }).errno;

            if (errno !== 1061 && errno !== 1060) throw error;
          }
        }

        await tx`insert into ${tx(names.migrations)} (version, applied_at)
                 values (${m.version}, ${Date.now()})`;
      }
    });
  } catch (error) {
    throw new WorkflowSchemaError(
      `WorkflowsModule: migrating the workflow tables failed: ${(error as Error)?.message}`,
      { cause: error },
    );
  }
}

/** @internal With `migrate: false`: fail unless the schema is at the latest version. */
export async function checkSchema(
  sql: SQL,
  dialect: WorkflowDialect,
  names: TableNames,
): Promise<void> {
  const latest = migrations(dialect.name, names).at(-1)!.version;
  let fix = `apply SqlWorkflowStore.migrationSql('${dialect.name}')`;
  let current = 0;

  try {
    const [row] = await sql`select max(version) as v from ${sql(names.migrations)}`;

    current = num(row?.v ?? 0) || 0;
  } catch (error) {
    throw new WorkflowSchemaError(
      `WorkflowsModule: the workflow tables are missing and migrate is off: ${fix} (${(error as Error)?.message})`,
      { cause: error },
    );
  }

  fix = `apply SqlWorkflowStore.migrationSql('${dialect.name}', { from: ${current} })`;

  if (current < latest)
    throw new WorkflowSchemaError(
      `WorkflowsModule: the workflow schema is at version ${current}, this version needs ${latest}; ${fix}`,
    );
}
