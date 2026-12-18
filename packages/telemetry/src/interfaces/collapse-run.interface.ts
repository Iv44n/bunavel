import type { SpanData } from './span-data.interface';
import type { Span } from '../trace/span';

/** A fold candidate held for the grace, in its run and in the stage's global order. */
export interface HeldEntry {
  span: Span;
  at: number;
  run: CollapseRun;
}

/** One run of identical siblings being collapsed. Times in Bun.nanoseconds(). */
export interface CollapseRun {
  /** Spans seen since the last summary: kept, failed and folded. */
  spans: number;
  /** Kept whole toward `keep` (failed spans and parents are kept besides). */
  kept: number;
  errors: number;
  totalNs: number;
  minNs: number;
  maxNs: number;
  folded: number;
  /** The first folded span: the summary takes its name, ids and key attributes. */
  sample: SpanData | undefined;
  /** The folded spans' first start and last end. */
  startNs: number;
  endNs: number;
  /** When the run last grew. */
  lastSeen: number;
  /** When the first candidate since the last summary was held (0: none). */
  firstHeld: number;
  /** Fold candidates held for the grace: a child may still start under one. */
  pending: HeldEntry[];
}
