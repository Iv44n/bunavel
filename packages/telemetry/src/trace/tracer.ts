import type { Attributes } from '@bunavel/core/internal';
import type { OtelApiBridge } from '../bridge/otel-api-bridge';
import type { Sampler } from '../interfaces/sampler.interface';
import type { SpanContext } from '../interfaces/span-context.interface';
import type { SpanKind } from '../interfaces/span-data.interface';
import { newSpanId, newTraceId } from './ids';
import { Span, type SpanLimits, type SpanSink } from './span';

/** Makes spans: ids, the sampling decision, and where ended spans go. */
export class Tracer {
  constructor(
    readonly sampler: Sampler,
    private readonly limits: SpanLimits,
    private readonly sink: SpanSink | undefined,
    /** Spans go to the app's OpenTelemetry SDK instead (see OtelApiBridge). */
    private readonly bridge?: OtelApiBridge,
  ) {}

  /**
   * A span, child of `parent` (or the root of a new trace). Sampled out, it still carries ids
   * and the parent's tracestate, so its context propagates with the sampled flag off.
   */
  startSpan(
    name: string,
    kind: SpanKind,
    parent: SpanContext | undefined,
    startNs = Bun.nanoseconds(),
    attributes?: Attributes,
  ): Span {
    if (this.bridge) {
      const b = this.bridge.start(name, kind, parent, startNs, attributes);
      const span = new Span(
        name,
        kind,
        b.context,
        parent?.spanId,
        startNs,
        b.recording,
        this.limits,
        b.finish,
      );

      span.parentRemote = parent?.isRemote === true;
      inheritOrigin(span, parent);

      if (b.recording && attributes) span.setAttributes(attributes);

      return span;
    }

    const traceId = parent?.traceId ?? newTraceId();
    const sampled = this.sampler.shouldSample(traceId, parent, name, kind);
    const context: SpanContext = {
      traceId,
      spanId: newSpanId(),
      traceFlags: sampled ? 1 : 0,
      traceState: parent?.traceState,
    };
    const span = new Span(
      name,
      kind,
      context,
      parent?.spanId,
      startNs,
      sampled,
      this.limits,
      this.sink,
    );

    span.parentRemote = parent?.isRemote === true;
    inheritOrigin(span, parent);

    if (sampled && attributes) span.setAttributes(attributes);

    return span;
  }

  /** Spans whose end waits on an async `onResponse` capture hook. */
  private readonly pending = new Set<Span>();

  /**
   * How many deferred spans haven't ended yet. A hook that ended its span itself isn't
   * counted: that span went to the processor already.
   */
  get deferred(): number {
    let n = 0;

    for (const span of this.pending) if (span.endNs < 0) n++;

    return n;
  }

  /**
   * Ends `span` (with `end`) once `wait` settles, either way. Meanwhile it counts as deferred
   * (see `deferred`). Never an unhandled rejection; a sink that throws doesn't escape.
   */
  defer(wait: Promise<unknown>, span: Span, end: () => void): void {
    this.pending.add(span);

    const run = (): void => {
      this.pending.delete(span);

      try {
        end();
      } catch {
        // A sink that throws: as when ending synchronously, the call goes on.
      }
    };

    void wait.then(run, run);
  }
}

/**
 * A child of a local span converts its times with its parent's clock offset (and remembers
 * it on its context for its own children): a re-anchor between the two can't put the
 * child's start before its parent's.
 */
function inheritOrigin(span: Span, parent: SpanContext | undefined): void {
  const own = parent && !parent.isRemote ? parent.originMs : undefined;

  if (own !== undefined && span.originMs !== undefined) span.originMs = own;

  if (span.originMs !== undefined) (span.context as { originMs?: number }).originMs = span.originMs;
}
