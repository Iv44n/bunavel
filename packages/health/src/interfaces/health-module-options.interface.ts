import type { HealthCheck } from '../health.types';
import type { HealthLogger } from './health-logger.interface';

export interface HealthModuleOptions {
  /**
   * Prefix of the two endpoints: `GET <path>/live` and `GET <path>/ready`. Default
   * `'/health'`. `null` serves neither (use `HealthCheckService` from your own controller).
   */
  path?: string | null;
  /** What `<path>/ready` checks. `<path>/live` checks nothing: it answers while the process runs. */
  checks?: HealthCheck[];
  /** ms each check may take before it is reported down. Default 1000; indicators can override it. */
  timeout?: number;
  /**
   * Report each check's data and error message. Default true, except false when
   * `NODE_ENV=production`. `false` leaves only `{ status }` per check; the logger still
   * gets the messages.
   */
  details?: boolean;
  /**
   * ms a `<path>/ready` result is reused for, and concurrent readiness requests share one
   * run. Default 1000: probes come every few seconds per prober, so a second of staleness
   * costs nothing, while it caps the load a busy or public endpoint can put on the
   * database, Redis and S3 at one round of checks per second. 0 runs the checks on every
   * request (concurrent requests still share a run). Doesn't apply to `check()`.
   */
  cacheTtl?: number;
  /**
   * ms after which a run that timed out no longer holds back a fresh one. Default 5 × the
   * check's timeout. While runs of a check are stuck (Bun's S3 and Redis clients can't
   * cancel a request), it answers `previous check still pending` at once, and starts a fresh
   * run only `staleAfter` after the newest stuck one, then 2×, 4× and at most 8× that as more
   * get stuck. A fresh run that answers shows recovery at once, with the stuck requests still
   * open. At most 16 runs per indicator are ever pending.
   */
  staleAfter?: number;
  /**
   * ms to keep serving after shutdown starts, with readiness already 503 `shutting_down`, so
   * load balancers stop sending traffic before the server stops. Default 0. Keep it below
   * the app's `beforeShutdownTimeout` (default 30 s), which cuts it short, and below your
   * orchestrator's grace period (Kubernetes: `terminationGracePeriodSeconds`, 30 s).
   */
  shutdownDelay?: number;
  /** Where checks going down (and back up) are logged. Default `console`; `false` for none. */
  logger?: HealthLogger | false;
}
