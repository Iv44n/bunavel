export interface BulkheadConfig {
  maxConcurrent: number;
  maxQueue: number;
  /** undefined: wait as long as it takes. */
  queueTimeoutMs: number | undefined;
}

/** A bulkhead's live numbers. */
export interface BulkheadStats {
  name: string;
  active: number;
  queued: number;
  maxConcurrent: number;
  maxQueue: number;
}

/** A bulkhead, shared by every policy and decorator that names it. */
export interface Bulkhead {
  readonly name: string;
  stats(): BulkheadStats;
}
