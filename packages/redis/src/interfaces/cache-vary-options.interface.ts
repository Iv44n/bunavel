import type { Context } from '@bunavel/http';
import type { CacheContextFn } from '../redis.types';

/** What else a cached route's key depends on (`@CacheVary()`). */
export interface CacheVaryOptions<C = Context> {
  /** Request headers whose values are part of the key, e.g. `['accept-language']`. */
  headers?: readonly string[];
  /** A value of the request that is part of the key, e.g. `(ctx) => ctx.user?.id`. */
  by?: CacheContextFn<string | number | null | undefined, C>;
}
