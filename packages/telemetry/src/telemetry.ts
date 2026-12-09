import type { Instrumentation } from '@bunavel/core/internal';
import type { OtelApiBridge } from './bridge/otel-api-bridge';
import { BatchSpanProcessor, type BatchStats } from './export/batch-span-processor';
import type { ResolvedTelemetryOptions } from './interfaces/resolved-telemetry-options.interface';
import { DEFAULT_SPAN_LIMITS } from './telemetry.constants';
import { Tracer } from './trace/tracer';

/** Each app's Telemetry, by its instrumentation: what `trace` and `@Span()` find. */
const byInstrumentation = new WeakMap<Instrumentation, Telemetry>();

/** @internal The Telemetry of an app's instrumentation. */
export function telemetryOf(instrumentation: Instrumentation | undefined): Telemetry | undefined {
  return instrumentation && byInstrumentation.get(instrumentation);
}

/** @internal */
export function registerTelemetry(
  instrumentation: Instrumentation,
  telemetry: Telemetry,
): () => void {
  byInstrumentation.set(instrumentation, telemetry);
  return () => {
    if (byInstrumentation.get(instrumentation) === telemetry)
      byInstrumentation.delete(instrumentation);
  };
}

/**
 * An app's tracing pipeline: the tracer, and the batch processor feeding the exporter (unless
 * spans go to the OpenTelemetry SDK through the bridge). Injectable: `forceFlush()` before a
 * short-lived process exits, `stats` for exported, dropped and failed span counts.
 */
export class Telemetry {
  readonly tracer: Tracer | undefined;
  readonly processor: BatchSpanProcessor | undefined;

  constructor(
    readonly options: ResolvedTelemetryOptions,
    readonly bridge?: OtelApiBridge,
  ) {
    const t = options.tracing;
    if (!t) return;
    const exporter = bridge ? undefined : t.exporter;
    this.processor = exporter
      ? new BatchSpanProcessor(exporter, t.batch, (error, n) => {
          console.warn(
            `[bunavel:telemetry] exporting ${n} span(s) failed:`,
            error instanceof Error ? error.message : error,
          );
        })
      : undefined;
    const processor = this.processor;
    this.tracer = new Tracer(
      t.sampler,
      DEFAULT_SPAN_LIMITS,
      processor && ((span) => processor.onEnd(span)),
      bridge,
    );
  }

  get stats(): BatchStats {
    return { ...(this.processor?.stats ?? { exported: 0, dropped: 0, failed: 0 }) };
  }

  /** Exports every ended span now. */
  forceFlush(timeoutMs?: number): Promise<void> {
    return this.processor?.forceFlush(timeoutMs) ?? Promise.resolve();
  }

  shutdown(timeoutMs?: number): Promise<void> {
    return this.processor?.shutdown(timeoutMs) ?? Promise.resolve();
  }
}
