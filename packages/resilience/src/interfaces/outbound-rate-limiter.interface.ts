export interface RateLimitConfig {
  /** Calls allowed per interval. */
  limit: number;
  intervalMs: number;
  /** Longest a call may wait for its turn before RateLimitedError (0: reject right away). */
  maxWaitMs: number;
}

/** An outbound rate limiter, shared by every policy that names it. */
export interface OutboundRateLimiter {
  readonly name: string;
  /** Calls available right now (negative while callers wait for reserved turns). */
  available(): number;
}
