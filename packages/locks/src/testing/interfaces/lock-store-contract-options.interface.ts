export interface LockStoreContractOptions {
  /** Add the race cases (concurrent acquirers on one key). Default true. */
  concurrent?: boolean;
  /** Concurrent callers per race. Default 16. */
  callers?: number;
  /**
   * Lease length (ms) in the expiry cases, which wait in real time (about 3 × this per
   * case). Default 200. Raise it for a store reached over a slow network.
   */
  expiryTtl?: number;
}
