import type { BatchStats } from '../export/batch-span-processor';

/** What the tracing pipeline counts (see Telemetry.stats). */
export interface TelemetryStats extends BatchStats {
  /** Spans folded into a summary span by `tracing.collapse` (not exported themselves). */
  collapsed: number;
  /** Spans skipped by a `tracing.skip` rule (the spans under them not counted). */
  skipped: number;
  /**
   * Spans not considered for collapsing because the stage already tracked its most runs
   * (`tracing.collapse.maxRuns`, 50 000 by default): non-zero means collapsing is partly off
   * under this load.
   */
  collapseRunsFull: number;
  /** Collapse candidates settled before their hold was out, because a hold cap was reached. */
  collapseGraceCut: number;
}
