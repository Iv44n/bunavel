export interface MemoryLockStoreOptions {
  /** Clock in ms, for tests. Default `performance.now` offset to the epoch. */
  now?: () => number;
}
