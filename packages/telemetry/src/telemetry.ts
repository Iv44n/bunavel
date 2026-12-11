import type { Instrumentation } from '@bunavel/core/internal';
import type { OtelApiBridge } from './bridge/otel-api-bridge';
import { BatchSpanProcessor, type BatchStats } from './export/batch-span-processor';
import type { ResolvedTelemetryOptions } from './interfaces/resolved-telemetry-options.interface';
import { PeriodicMetricReader } from './export/metric-reader';
import { Metrics } from './metrics/metrics';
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
  /** The app's instruments (also injectable as Metrics), when metrics are on. */
  readonly metrics: Metrics | undefined;
  readonly reader: PeriodicMetricReader | undefined;
  /** The port of the Prometheus endpoint when it has one of its own (`prometheus.port`). */
  metricsPort: number | undefined;

  constructor(
    readonly options: ResolvedTelemetryOptions,
    readonly bridge?: OtelApiBridge,
  ) {
    const m = options.metrics;

    if (m) {
      const metrics = (this.metrics = new Metrics(m.cardinalityLimit));

      if (m.exporter)
        this.reader = new PeriodicMetricReader(
          () => metrics.collect(),
          m.exporter,
          m.interval,
          m.timeout,
          (error) => {
            console.warn(
              '[bunavel:telemetry] exporting metrics failed:',
              error instanceof Error ? error.message : error,
            );
          },
        );
    }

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

  /** Exports every ended span, and the metrics, now. */
  async forceFlush(timeoutMs?: number): Promise<void> {
    await Promise.all([this.processor?.forceFlush(timeoutMs), this.reader?.flush()]);
  }

  async shutdown(timeoutMs?: number): Promise<void> {
    await Promise.all([this.processor?.shutdown(timeoutMs), this.reader?.shutdown(timeoutMs)]);
  }
}
