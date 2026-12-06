export interface MemoryStoreOptions {
  /** Evict the oldest writes beyond this many entries. Default unbounded. */
  maxEntries?: number;
  /** How often expired entries are swept, in ms. Default 60_000; 0 disables the sweep. */
  sweepIntervalMs?: number;
}
