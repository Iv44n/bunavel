/** Folding runs of identical sibling spans (an N+1 query loop) into one summary span. */
export interface SpanCollapseOptions {
  /** Default true once `collapse` is given; `false` turns it off. */
  enabled?: boolean;
  /** Identical siblings kept in full before the rest are folded. Default 5. */
  keep?: number;
  /**
   * Attributes that, with the name and kind, identify a span: one must be present for it to
   * be folded, and two spans are "the same" when they agree on them (a list inside is a group
   * that counts only when all of it is present). Default COLLAPSE_KEY_ATTRIBUTES: the query
   * text, route, URL, RPC method, destination, function. Replaces the default; spread it to
   * extend it. COLLAPSE_QUALIFIER_ATTRIBUTES (system, host) always refine the key.
   */
  keyAttributes?: ReadonlyArray<string | readonly string[]>;
  /**
   * Fold candidates held at once, across runs, while they wait out the 0.5 to 1 s hold. Past it
   * the oldest is settled early (`stats.collapseGraceCut`). Default: 4 batch queues
   * (`batch.maxQueueSize` × 4), 8192 at least. Memory: that many ended spans, at most.
   */
  maxHeld?: number;
  /** Runs (a parent and a key) tracked at once; past it, new runs aren't collapsed. 50 000. */
  maxRuns?: number;
}

/** When runs are settled and summarised, and how much is held (ms, and spans). */
export interface CollapseTiming {
  graceMs: number;
  idleMs: number;
  maxAgeMs: number;
  maxFolded: number;
  /** Runs tracked at once; past it, new runs aren't collapsed (counted in `runsFull`). */
  maxRuns: number;
  /** Candidates held per run: past it, the run's oldest settles now. */
  maxPendingPerRun: number;
  /** Candidates held across all runs: past it, the oldest held in any run settles now. */
  maxPending: number;
  maxOutbox: number;
  maxRecentEnds: number;
}

/** SpanCollapseOptions with defaults applied. */
export interface ResolvedCollapse {
  keep: number;
  keyAttributes: ReadonlyArray<string | readonly string[]>;
  /**
   * Every attribute that is part of the key when present: those in `keyAttributes` (group
   * members included) and COLLAPSE_QUALIFIER_ATTRIBUTES.
   */
  keyNames: readonly string[];
  maxHeld: number;
  maxRuns: number;
}
