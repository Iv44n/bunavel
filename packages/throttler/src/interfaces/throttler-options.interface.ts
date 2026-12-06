import type { Context } from '@bunavel/http';
import type { Limit } from '../throttler.types';

/** One named limit: at most `limit` requests per `ttl` ms, per client and route. */
export interface ThrottlerOptions {
  /** Default 'default'. Refer to it in @Throttle({ name: ... }) and @SkipThrottle({ name: true }). */
  name?: string;
  limit: Limit;
  /** Window in ms (`seconds(10)`, `minutes(1)`). */
  ttl: number;
  /** Skip just this limit for some requests. */
  skipIf?: (ctx: Context) => boolean;
}
