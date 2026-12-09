import type { SpanContext } from './span-context.interface';
import type { SpanKind } from './span-data.interface';

/** Decides whether a new span (and its trace) is recorded and exported. */
export interface Sampler {
  shouldSample(
    traceId: string,
    parent: SpanContext | undefined,
    name: string,
    kind: SpanKind,
  ): boolean;
  /**
   * The decision when it never depends on the parent or the trace (always on, always off):
   * a call can then be decided without reading its incoming context.
   */
  readonly constant?: boolean;
  toString(): string;
}
