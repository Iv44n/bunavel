import type { Context } from 'bunavel';
import { safeEqual } from 'bunavel/auth';
import { minutes, seconds, type ThrottlerModuleOptions } from 'bunavel/throttler';
import { COUNT_BY_IP } from './common/count-by-ip.decorator';

export interface RateLimitConfig {
  /** Share counts between instances through Redis; unset counts in this process. */
  redisUrl?: string;
  /** The API keys the app issued: a request carrying one is counted against that key. */
  apiKeys?: readonly string[];
  /** Requests carrying this token in `x-internal-token` are never limited. */
  internalToken?: string;
}

const list = (value: string | undefined) =>
  (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

export const rateLimitConfig = (): RateLimitConfig => ({
  redisUrl: process.env.REDIS_URL || undefined,
  apiKeys: list(process.env.API_KEYS),
  internalToken: process.env.INTERNAL_TOKEN || undefined,
});

/** The limits and who they count against; the storage is added by the module. */
export function throttlerOptions(config: RateLimitConfig): ThrottlerModuleOptions {
  const apiKeys = new Set(config.apiKeys);
  const internalToken = config.internalToken || undefined;

  return {
    throttlers: [
      // A burst limit and a sustained one: every request counts against both.
      { name: 'short', ttl: seconds(1), limit: 3 },
      { name: 'long', ttl: minutes(1), limit: 20 },
    ],
    // A key the app issued gets a bucket of its own. Anything else (no key, an unknown key) is
    // counted by IP: a client can't escape its limit by sending a new header value each time.
    // Routes marked @CountByIp() (login) always count by IP.
    getTracker: (ctx: Context) => {
      if (ctx.route.metadata.get(COUNT_BY_IP)) return undefined;

      const key = ctx.headers.get('x-api-key');

      return key !== null && apiKeys.has(key) ? `key:${key}` : undefined;
    },
    skipIf: (ctx: Context) => {
      const token = ctx.headers.get('x-internal-token');

      // Constant time, so response timing doesn't reveal how much of a guess was right.
      return internalToken !== undefined && token !== null && safeEqual(token, internalToken);
    },
  };
}
