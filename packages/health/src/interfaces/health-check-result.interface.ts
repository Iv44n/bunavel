import type { HealthIndicatorResult, HealthStatus } from '../health.types';

/**
 * The response shape: `status`, then `info` (checks that are up), `error` (those down) and
 * `details` (all).
 */
export interface HealthCheckResult {
  status: HealthStatus;
  info: HealthIndicatorResult;
  error: HealthIndicatorResult;
  details: HealthIndicatorResult;
}
