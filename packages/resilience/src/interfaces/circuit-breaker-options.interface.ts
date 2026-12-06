import type { Duration, SlidingWindow } from '../resilience.types';

export interface CircuitBreakerOptions {
  /** Breakers with the same name share state. Default: the preset's name, else `Class.method`. */
  name?: string;
  /** Failure percentage (0-100] that opens the breaker. Default 50. */
  failureRateThreshold?: number;
  /** Calls the window needs before the rate counts. Default 10. */
  minimumCalls?: number;
  /** Default the last 20 calls: `{ type: 'count', size: 20 }`, or `{ type: 'time', size: '30s' }`. */
  slidingWindow?: SlidingWindow;
  /** How long it stays open before letting a probe through. Default `'30s'`. */
  openDuration?: Duration;
  /** Probes allowed while half-open; that many successes close it. Default 1. */
  halfOpenMaxCalls?: number;
  /**
   * Whether an error counts as a failure. Default: every error except client errors (4xx other
   * than 408 and 429). Timeouts count; other policies' rejections and caller aborts never do.
   */
  recordIf?: (error: unknown) => boolean;
}
