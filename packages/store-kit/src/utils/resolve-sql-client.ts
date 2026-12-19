import { sql as defaultSql, type SQL } from 'bun';

/**
 * A store's client: the one given, else the SqlModule connection the caller resolved
 * (`fromModule`), else Bun's default `sql` (`DATABASE_URL`). A named connection that isn't
 * registered fails, naming `owner`.
 */
export function resolveSqlClient(
  explicit: SQL | undefined,
  connection: string | undefined,
  fromModule: SQL | undefined,
  owner: string,
): SQL {
  if (explicit) return explicit;

  if (fromModule) return fromModule;

  if (connection !== undefined)
    throw new Error(
      `${owner}: no SqlModule connection named "${connection}"; register it with SqlModule.forRoot({ name: '${connection}', ... })`,
    );

  return defaultSql;
}
