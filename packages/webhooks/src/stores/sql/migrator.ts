import type { SQL } from 'bun';
import { WebhookSchemaError } from '../../errors';
import { num } from './rows';
import { LATEST_VERSION, migrations, type WebhookDialectName, type WebhookTables } from './schema';

/** The applied schema version, 0 when the migrations table doesn't exist. */
export async function schemaVersion(sql: SQL, t: WebhookTables): Promise<number> {
  try {
    const [row] = await sql<Array<{ v: unknown }>>`
      select max(version) as v from ${sql(t.migrations)}`;

    return row?.v === null || row?.v === undefined ? 0 : num(row.v);
  } catch {
    return 0;
  }
}

/**
 * Bring the schema to the latest version, or (with `migrate` off) fail naming what to apply.
 * Every statement is `create ... if not exists` and the version rows are inserted ignoring
 * conflicts, so instances booting together can all run it.
 */
export async function migrateSchema(
  sql: SQL,
  dialect: WebhookDialectName,
  t: WebhookTables,
  migrate: boolean,
): Promise<void> {
  if (dialect === 'sqlite') {
    const [row] = await sql<Array<{ timeout: number }>>`pragma busy_timeout`;

    if (!row || Number(row.timeout) === 0) await sql`pragma busy_timeout = 5000`;
  }

  const version = await schemaVersion(sql, t);

  if (version >= LATEST_VERSION) return;

  if (!migrate)
    throw new WebhookSchemaError(
      `webhook store: the schema is at version ${version}, ${LATEST_VERSION} is needed, and migrate is off: ` +
        `apply migrationSql('${dialect}') in a migration`,
    );

  const all = migrations(dialect, t);

  for (let v = version + 1; v <= LATEST_VERSION; v++) {
    for (const statement of all[v - 1]!) await retrying(() => sql.unsafe(statement));

    const m = sql(t.migrations);
    const now = Date.now();

    if (dialect === 'mysql')
      await sql`insert ignore into ${m} (version, applied_at) values (${v}, ${now})`;
    else
      await sql`insert into ${m} (version, applied_at) values (${v}, ${now}) on conflict (version) do nothing`;
  }
}

/** A concurrent `create ... if not exists` from another instance can fail once; retry it. */
async function retrying(fn: () => Promise<unknown>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await fn();

      return;
    } catch (error) {
      if (attempt >= 5)
        throw new WebhookSchemaError(
          `webhook store: migrating failed: ${(error as Error)?.message}`,
          {
            cause: error,
          },
        );

      await Bun.sleep(20 * attempt);
    }
  }
}
