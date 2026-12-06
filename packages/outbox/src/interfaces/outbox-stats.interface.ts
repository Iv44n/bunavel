/** Backlog numbers, from one query (`outbox.stats()`, the health indicator). */
export interface OutboxStats {
  /** Not yet published or dead-lettered (due, scheduled or leased). */
  pending: number;
  /** Due now and not leased: what the next claim can take. */
  ready: number;
  /** Leased by a relay right now. */
  inFlight: number;
  /** Dead-lettered, waiting for `requeue()` or `purge()`. */
  dead: number;
  /**
   * Age (since it was added) of the oldest pending message that is due, in ms; null when
   * there is none. Messages scheduled for later or backing off before a retry don't count
   * until they are due again.
   */
  oldestPendingAgeMs: number | null;
  /** How long the most overdue ready message has waited past its due time, in ms (0 when none). */
  lagMs: number;
}

/** What one `relay.runOnce()` did. */
export interface RelayRunResult {
  claimed: number;
  published: number;
  retried: number;
  deadLettered: number;
  /** Claimed but handed back unpublished (shutdown). */
  released: number;
  leaseLost: number;
}
