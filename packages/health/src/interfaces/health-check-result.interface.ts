import type { HealthIndicatorResult, HealthStatus } from '../health.types';

/** Terminus's response shape: `info` holds the checks that are up, `error` those down, `details` all. */
export interface HealthCheckResult {
  status: HealthStatus;
  info: HealthIndicatorResult;
  error: HealthIndicatorResult;
  details: HealthIndicatorResult;
}
