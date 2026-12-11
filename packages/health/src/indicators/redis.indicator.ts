import type { RedisClient } from 'bun';
import type {
  HealthCheckContext,
  HealthIndicator,
  IndicatorOptions,
} from '../interfaces/indicator.interface';
import { defineIndicator, required } from '../utils/define-indicator';
import { loadRedis } from '../utils/peers';

export interface RedisCheckOptions extends IndicatorOptions {
  /** A named RedisModule connection (`RedisModule.forRoot({ name })`). Default: the default one. */
  connection?: string;
  /** Check this client instead of one from RedisModule. */
  client?: RedisClient;
}

/**
 * `PING` on a RedisModule connection (Bun's RedisClient). Bun has no per-command timeout, so
 * a ping stuck behind reconnect backoff is reported down at the timeout. Default name:
 * `redis`, or `redis:<connection>`.
 */
export function redisCheck(options: RedisCheckOptions = {}): HealthIndicator {
  const { connection, client } = options;
  const name = connection ? `redis:${connection}` : 'redis';

  return defineIndicator('redisCheck()', name, options, async (ctx) => {
    const redis = client ?? (await redisClient(ctx, connection));
    // Not raced against the signal: the run stays pending while the PING does, so the
    // single flight in runCheck bounds the PINGs per indicator.
    const reply = await redis.ping();

    if (reply !== 'PONG') throw new Error('unexpected PING reply');
  });
}

async function redisClient(
  ctx: HealthCheckContext,
  connection: string | undefined,
): Promise<RedisClient> {
  const { RedisModule } = await loadRedis();

  return required(
    ctx.resolve(RedisModule.token(connection)),
    `RedisModule connection "${connection ?? 'default'}"`,
  );
}
