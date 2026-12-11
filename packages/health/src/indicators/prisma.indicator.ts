import type { HealthIndicator, IndicatorOptions } from '../interfaces/indicator.interface';
import { defineIndicator, required } from '../utils/define-indicator';
import { loadPrisma } from '../utils/orm-peers';

export interface PrismaCheckOptions extends IndicatorOptions {
  /** A named client (`PrismaModule.forRoot({ name })`). Default: the default one. */
  connection?: string;
}

/**
 * `SELECT 1` through a PrismaModule client (`@bunavel/prisma`). Prisma can't cancel a query,
 * so on timeout the ping is abandoned and the check reports down. Default name: `prisma`, or
 * `prisma:<connection>`.
 */
export function prismaCheck(options: PrismaCheckOptions = {}): HealthIndicator {
  const { connection } = options;
  const name = connection ? `prisma:${connection}` : 'prisma';

  return defineIndicator('prismaCheck()', name, options, async (ctx) => {
    const { getConnectionManagerToken } = await loadPrisma();
    const manager = required(
      ctx.resolve(getConnectionManagerToken(connection)),
      `PrismaModule client "${connection ?? 'default'}"`,
    );

    await manager.ping(ctx.signal);
  });
}
