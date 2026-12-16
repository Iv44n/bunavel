/** This process's place in a cluster. Outside a cluster: `{ index: 0, count: 1 }`. */
export interface ClusterWorker {
  /** 0-based, stable across restarts: a restarted worker keeps its index. */
  readonly index: number;
  /** How many worker processes the cluster runs. */
  readonly count: number;
}

export interface ClusterOptions {
  /**
   * Worker processes. A number, or `'auto'` for one per CPU core
   * (`navigator.hardwareConcurrency`, the machine's cores: in a container with a CPU quota, set a
   * number). Default: `$WEB_CONCURRENCY` (a number or `auto`), else 1.
   * With 1, the bootstrap runs in this process and no supervisor starts.
   */
  workers?: number | 'auto';
  /**
   * Milliseconds a worker gets to exit after the supervisor forwards SIGTERM or SIGINT, before it
   * is sent SIGKILL. Default 15000: longer than the app's own `shutdownTimeout` (10 s), so a
   * draining worker finishes first. A second signal to the supervisor kills at once.
   */
  gracePeriod?: number;
  /**
   * Crash-loop guard: once workers have been restarted more than this many times within
   * `restartWindow`, the supervisor stops every worker and exits with code 1. Default
   * `3 * workers`.
   */
  maxRestarts?: number;
  /** Milliseconds over which `maxRestarts` is counted. Default 10000. */
  restartWindow?: number;
  /** Milliseconds before a worker that exited is started again. Default 200. */
  restartDelay?: number;
  /**
   * Extra environment variables for one worker, e.g. `DB_POOL_MAX` from
   * `clusterShare(total, worker)`. Merged over the supervisor's own environment.
   */
  env?: (worker: ClusterWorker) => Record<string, string>;
}
