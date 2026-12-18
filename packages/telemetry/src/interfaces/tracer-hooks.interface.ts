import type { SkipPredicate } from './span-skip.interface';

/** What else the tracer is told about, or asks, as spans start. */
export interface TracerHooks {
  /** `tracing.skip`: true leaves the span (and the spans started directly under it) unrecorded. */
  skip?: SkipPredicate;
}
