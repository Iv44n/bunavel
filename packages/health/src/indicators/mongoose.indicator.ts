import type { HealthIndicator, IndicatorOptions } from '../interfaces/indicator.interface';
import { defineIndicator, required } from '../utils/define-indicator';
import { loadMongoose } from '../utils/orm-peers';

export interface MongooseCheckOptions extends IndicatorOptions {
  /** A named connection (`MongooseModule.forRoot(uri, { connectionName })`). Default: the default one. */
  connection?: string;
}

/**
 * A `ping` command on a MongooseModule connection (`@bunavel/mongoose`), cancelled on timeout.
 * Down while the connection isn't connected. Default name: `mongoose`, or
 * `mongoose:<connection>`.
 */
export function mongooseCheck(options: MongooseCheckOptions = {}): HealthIndicator {
  const { connection } = options;
  const name = connection ? `mongoose:${connection}` : 'mongoose';

  return defineIndicator('mongooseCheck()', name, options, async (ctx) => {
    const { getConnectionManagerToken } = await loadMongoose();
    const manager = required(
      ctx.resolve(getConnectionManagerToken(connection)),
      `MongooseModule connection "${connection ?? 'default'}"`,
    );

    await manager.ping(ctx.signal);
  });
}
