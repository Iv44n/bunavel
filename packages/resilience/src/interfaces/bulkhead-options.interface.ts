import type { Duration } from '../resilience.types';

export interface BulkheadOptions {
  /** Bulkheads with the same name share their slots. Default: the preset's name, else `Class.method`. */
  name?: string;
  /** Calls running at once. Default 10. */
  maxConcurrent?: number;
  /** Calls waiting for a slot. Default 0 (reject right away). */
  maxQueue?: number;
  /** Longest wait in the queue. Default: no limit. */
  queueTimeout?: Duration;
}
