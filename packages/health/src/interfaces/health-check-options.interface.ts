/** Options for one `HealthCheckService.check()` call. */
export interface HealthCheckOptions {
  /** ms per check; default HealthModule's `timeout`. */
  timeout?: number;
  /** Default HealthModule's `details`. */
  details?: boolean;
  /**
   * Run the checks during shutdown too. Default false: once shutdown starts, `check()`
   * answers `shutting_down` without running anything. Set it for a custom liveness endpoint.
   */
  ignoreShutdown?: boolean;
}
