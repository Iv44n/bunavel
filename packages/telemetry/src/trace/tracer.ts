import type { Attributes } from '@bunavel/core/internal';
import type { OtelApiBridge } from '../bridge/otel-api-bridge';
import { DEFAULT_ERROR_TRACKING } from '../errors/errors.constants';
import type { ResolvedErrorTracking } from '../interfaces/error-tracking-options.interface';
import type { Sampler } from '../interfaces/sampler.interface';
import type { SpanContext } from '../interfaces/span-context.interface';
import type { SpanKind } from '../interfaces/span-data.interface';
import type { TracerHooks } from '../interfaces/tracer-hooks.interface';
import { newSpanId, newTraceId } from './ids';
import { collapsing, markParent, trackLive } from './propagated';
import { isSkipped, markSkipped } from './skipped';
import { Span, type SpanLimits, type SpanSink } from './span';

/** Makes spans: ids, the sampling decision, and where ended spans go. */
export class Tracer {
  /** Spans skipped by a `tracing.skip` rule (their children not counted). */
  skipped = 0;

  constructor(
    readonly sampler: Sampler,
    private readonly limits: SpanLimits,
    private readonly sink: SpanSink | undefined,
    /** Spans go to the app's OpenTelemetry SDK instead (see OtelApiBridge). */
    private readonly bridge?: OtelApiBridge,
    private readonly hooks: TracerHooks = {},
    /** How recorded errors are described (cause chains, source context). */
    private readonly errors: ResolvedErrorTracking = DEFAULT_ERROR_TRACKING,
  ) {}

  /**
   * A span, child of `parent` (or the root of a new trace). Sampled out, it still carries ids
   * and the parent's tracestate, so its context propagates with the sampled flag off.
   * `alwaysSample` records it whatever the sampler says (a crash must not be sampled away);
   * through the OpenTelemetry SDK bridge, the SDK's sampler still decides.
   */
  startSpan(
    name: string,
    kind: SpanKind,
    parent: SpanContext | undefined,
    startNs = Bun.nanoseconds(),
    attributes?: Attributes,
    alwaysSample = false,
  ): Span {
    const local = parent !== undefined && parent.isRemote !== true;

    // Whichever app's tracer skipped the parent: this one skips the child, rules or none.
    if (local && isSkipped(parent)) return this.skip(name, kind, parent, startNs);

    if (this.bridge) {
      // The SDK's sampler decides inside start(), whatever the parent's flag: rules always run
      // (on all but an always-sampled crash span).
      if (!alwaysSample && this.skips(name, kind, parent, attributes))
        return this.skip(name, kind, parent, startNs);

      const b = this.bridge.start(name, kind, parent, startNs, attributes);

      if (b.recording && local && collapsing()) markParent(parent);

      const span = new Span(
        name,
        kind,
        b.context,
        parent?.spanId,
        startNs,
        b.recording,
        this.limits,
        b.finish,
        this.errors,
      );

      span.parentRemote = parent?.isRemote === true;
      inheritOrigin(span, parent);

      if (b.recording && attributes) span.setAttributes(attributes);

      return span;
    }

    const traceId = parent?.traceId ?? newTraceId();
    const sampled = alwaysSample || this.sampler.shouldSample(traceId, parent, name, kind);

    // Rules run on sampled spans only: an unsampled one records nothing anyway. The sampler
    // therefore sees spans a rule then skips (a ratio sampler counts them in its share). An
    // always-sampled crash span is never skipped: `errors.unhandled` turns those off.
    if (sampled && !alwaysSample && this.skips(name, kind, parent, attributes))
      return this.skip(name, kind, parent, startNs, traceId);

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
      this.errors,
    );

    span.parentRemote = parent?.isRemote === true;
    inheritOrigin(span, parent);

    if (sampled && attributes) span.setAttributes(attributes);

    // Any tracer flags the parent while a collapse stage runs anywhere in the process: a
    // child started by another app under this app's span still keeps that span whole.
    // While open, a link or a rebuilt context naming it by id finds it (see trackLive).
    if (sampled && local && collapsing()) {
      markParent(parent);
      trackLive(context);
    }

    return span;
  }

  /** Whether `tracing.skip` has rules: a span's name and attributes are read by them. */
  get skipping(): boolean {
    return this.hooks.skip !== undefined;
  }

  /** Whether a `tracing.skip` rule skips this span (counted). */
  private skips(
    name: string,
    kind: SpanKind,
    parent: SpanContext | undefined,
    attributes: Attributes | undefined,
  ): boolean {
    if (!this.hooks.skip?.({ name, kind, attributes: attributes ?? {}, parent })) return false;

    this.skipped++;

    return true;
  }

  /**
   * A skipped span: non-recording and unsampled, its context marked so that spans started
   * directly under it, by any app's tracer in the process, are skipped whatever the sampler
   * says. A call that crosses a carrier (a
   * queue job, even one run in this process, a microservice message, another service) starts
   * from the propagated context, sampled flag off: a parent-based sampler skips it, any other
   * decides afresh. Rules run only on spans the sampler records; with the OpenTelemetry SDK,
   * whose sampler decides later, they always run.
   */
  private skip(
    name: string,
    kind: SpanKind,
    parent: SpanContext | undefined,
    startNs: number,
    traceId = parent?.traceId ?? newTraceId(),
  ): Span {
    const context: SpanContext = {
      traceId,
      spanId: newSpanId(),
      traceFlags: 0,
      traceState: parent?.traceState,
    };
    const span = new Span(
      name,
      kind,
      context,
      parent?.spanId,
      startNs,
      false,
      this.limits,
      undefined,
    );

    span.parentRemote = parent?.isRemote === true;
    markSkipped(context);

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
