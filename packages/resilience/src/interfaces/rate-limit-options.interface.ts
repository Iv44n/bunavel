import type { Duration } from '../resilience.types';

export interface RateLimitOptions {
  /** Limiters with the same name share their budget. Default: the preset's name. */
  name?: string;
  /** Calls per `interval`. */
  limit: number;
  interval: Duration;
  /** Longest a call may wait for its turn. Default 0 (reject right away). */
  maxWait?: Duration;
}
