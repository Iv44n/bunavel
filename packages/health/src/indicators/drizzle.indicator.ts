import type {
  HealthCheckContext,
  HealthIndicator,
  IndicatorOptions,
} from '../interfaces/indicator.interface';
import { defineIndicator, required } from '../utils/define-indicator';
import { loadDrizzle, type DrizzleManagerLike } from '../utils/peers';

export interface DrizzleCheckOptions extends IndicatorOptions {
  /** A named database (`DrizzleModule.forRoot({ name })`). Default: the default one. */
  connection?: string;
}

/**
 * `SELECT 1` on a DrizzleModule database's client (`@bunavel/drizzle`): Bun.sql (cancelled on
 * timeout) or bun:sqlite. A database sharing a SqlModule connection (`sql: 'default'`) is the
 * same pool `sqlCheck()` pings; this one covers clients DrizzleModule opened or was given.
 * Default name: `drizzle`, or `drizzle:<connection>`.
 */
export function drizzleCheck(options: DrizzleCheckOptions = {}): HealthIndicator {
  const { connection } = options;
  const name = connection ? `drizzle:${connection}` : 'drizzle';

  return defineIndicator('drizzleCheck()', name, options, async (ctx) => {
    const manager = await drizzleManager(ctx, connection);

    await manager.ping(ctx.signal);
  });
}

async function drizzleManager(
  ctx: HealthCheckContext,
  connection: string | undefined,
): Promise<DrizzleManagerLike> {
  const { getConnectionManagerToken } = await loadDrizzle();

  return required(
    ctx.resolve(getConnectionManagerToken(connection)),
    `DrizzleModule database "${connection ?? 'default'}"`,
  );
}
