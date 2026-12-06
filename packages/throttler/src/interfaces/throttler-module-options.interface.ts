import type { Context } from '@bunavel/http';
import type { ThrottlerStorage } from '../storage/throttler.storage';
import type { Awaitable, TrustProxy } from '../throttler.types';
import type { ThrottlerOptions } from './throttler-options.interface';

export interface ThrottlerModuleOptions {
  /** One or more named limits; every one applies (the strictest decides). */
  throttlers: ThrottlerOptions[];
  /** Default: a MemoryThrottlerStorage. Use RedisThrottlerStorage for several instances. */
  storage?: ThrottlerStorage;
  /**
   * Who a request counts against. Default: the client IP (see `trustProxy`). Return a user
   * id, an API key's id, etc.; return undefined to fall back to the IP.
   */
  getTracker?: (ctx: Context) => Awaitable<string | undefined>;
  /** Which proxy headers to trust for the client IP. Default false: the socket address only. */
  trustProxy?: TrustProxy;
  /** IPv6 clients are grouped by this prefix length. Default 64; false keys by full address. */
  ipv6Subnet?: number | false;
  /** Skip rate limiting for some requests (health checks, internal callers). */
  skipIf?: (ctx: Context) => boolean;
  /** Send RateLimit-* headers on allowed requests. Default true (429s always carry them). */
  headers?: boolean;
  /** 429 message. Default 'Too Many Requests'. */
  errorMessage?: string;
}

/** Normalized options, as ThrottlerGuard reads them: `inject(THROTTLER_OPTIONS)`. */
export type ResolvedThrottlerOptions = Omit<ThrottlerModuleOptions, 'throttlers'> & {
  throttlers: Array<ThrottlerOptions & { name: string }>;
};
