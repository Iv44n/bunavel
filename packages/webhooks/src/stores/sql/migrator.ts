import type { SQL } from 'bun';
import { ensureBusyTimeout } from '@bunavel/store-kit';
import { WebhookSchemaError } from '../../errors';
import {
  LATEST_VERSION,
  migrationRunner,
  type WebhookDialectName,
  type WebhookTables,
} from './schema';

/** The applied schema version, 0 when the migrations table doesn't exist. */
export function schemaVersion(
  sql: SQL,
  dialect: WebhookDialectName,
  t: WebhookTables,
): Promise<number> {
  return migrationRunner(dialect, t).version(sql);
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
  if (dialect === 'sqlite') await ensureBusyTimeout(sql);

  const version = await schemaVersion(sql, dialect, t);

  if (version >= LATEST_VERSION) return;

  if (!migrate)
    throw new WebhookSchemaError(
      `webhook store: the schema is at version ${version}, ${LATEST_VERSION} is needed, and migrate is off: ` +
        `apply migrationSql('${dialect}') in a migration`,
    );

  await migrationRunner(dialect, t).run(sql);
}
