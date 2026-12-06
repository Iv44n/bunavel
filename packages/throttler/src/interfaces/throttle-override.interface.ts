import type { Limit } from '../throttler.types';

/** Overrides for one named throttler on a route or controller. */
export interface ThrottleOverride {
  limit?: Limit;
  /** Window in ms. */
  ttl?: number;
}
