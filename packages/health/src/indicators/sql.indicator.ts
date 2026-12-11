import type { SQL } from 'bun';
import type {
  HealthCheckContext,
  HealthIndicator,
  IndicatorOptions,
} from '../interfaces/indicator.interface';
import { defineIndicator, required } from '../utils/define-indicator';
import { loadSql } from '../utils/peers';

export interface SqlCheckOptions extends IndicatorOptions {
  /** A named SqlModule connection (`SqlModule.forRoot({ name })`). Default: the default one. */
  connection?: string;
  /** Check this client instead of one from SqlModule. */
  client?: SQL;
}

/**
 * `SELECT 1` on a SqlModule connection (Bun.sql: Postgres, MySQL or SQLite). On timeout the
 * query is cancelled (`query.cancel()`). Default name: `sql`, or `sql:<connection>`.
 */
export function sqlCheck(options: SqlCheckOptions = {}): HealthIndicator {
  const { connection, client } = options;
  const name = connection ? `sql:${connection}` : 'sql';

  return defineIndicator('sqlCheck()', name, options, async (ctx) => {
    const sql = client ?? (await sqlClient(ctx, connection));
    const query = sql`select 1`;

    // Block body, not `() => query.cancel()`: cancel() returns the query, which then
    // rejects, and Bun 1.4.5 prints a rejected promise returned from an event listener as an
    // error (even though it's handled below) and makes the process exit with code 1.
    const onAbort = () => {
      query.cancel();
    };

    ctx.signal.addEventListener('abort', onAbort, { once: true });

    try {
      await query;
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
    }
  });
}

async function sqlClient(ctx: HealthCheckContext, connection: string | undefined): Promise<SQL> {
  const { SqlModule } = await loadSql();

  return required(
    ctx.resolve(SqlModule.token(connection)),
    `SqlModule connection "${connection ?? 'default'}"`,
  );
}
