import { type SpanData, SpanStatusCode } from '../interfaces/span-data.interface';
import type { CollapseRun } from '../interfaces/collapse-run.interface';

/** A run with nothing in it yet. */
export function newRun(): CollapseRun {
  return {
    spans: 0,
    kept: 0,
    errors: 0,
    totalNs: 0,
    minNs: Infinity,
    maxNs: 0,
    folded: 0,
    sample: undefined,
    startNs: Infinity,
    endNs: 0,
    lastSeen: 0,
    firstHeld: 0,
    pending: [],
  };
}

/** Folds a span into its run: the summary stands for it from now on. */
export function foldInto(run: CollapseRun, span: SpanData): void {
  run.folded++;
  run.sample ??= span;
  run.startNs = Math.min(run.startNs, span.startNs);
  run.endNs = Math.max(run.endNs, span.endNs);
}

/** Forgets what the run folded (its one folded span went on itself); its counts stay. */
export function resetFold(run: CollapseRun): void {
  run.folded = 0;
  run.sample = undefined;
  run.startNs = Infinity;
  run.endNs = 0;
}

/** Starts the run's next summary: what it kept, held and when it was last seen stay. */
export function resetRun(run: CollapseRun): void {
  run.spans = 0;
  run.errors = 0;
  run.totalNs = 0;
  run.minNs = Infinity;
  run.maxNs = 0;
  run.folded = 0;
  run.sample = undefined;
  run.startNs = Infinity;
  run.endNs = 0;
  run.firstHeld = 0;
}

/** Adds a span to its run's counts. */
export function countInRun(run: CollapseRun, span: SpanData): void {
  const duration = span.endNs - span.startNs;

  run.spans++;
  run.totalNs += duration;
  run.minNs = Math.min(run.minNs, duration);
  run.maxNs = Math.max(run.maxNs, duration);

  if (span.status.code === SpanStatusCode.ERROR) run.errors++;
}
