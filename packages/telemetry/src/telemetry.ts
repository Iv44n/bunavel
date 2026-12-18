import type { Instrumentation } from '@bunavel/core/internal';
import type { OtelApiBridge } from './bridge/otel-api-bridge';
import { BatchSpanProcessor, type BatchStats } from './export/batch-span-processor';
import type { ResolvedTelemetryOptions } from './interfaces/resolved-telemetry-options.interface';
import { PeriodicMetricReader } from './export/metric-reader';
import { OtlpWorkerExporter } from './export/otlp-worker-exporter';
import { Metrics } from './metrics/metrics';
import { DEFAULT_SPAN_LIMITS } from './telemetry.constants';
import { Tracer } from './trace/tracer';

/** A worker exporter of this Telemetry's own: resolved options may be shared by two apps. */
function ownExporter<T>(exporter: T): T {
  return exporter instanceof OtlpWorkerExporter ? (exporter.forUser() as T) : exporter;
}

/**
 * An exporter without its shutdown(): for one object exporting both spans and metrics, which
 * Telemetry shuts down itself, once, after both pipelines.
 */
function withoutShutdown<T extends { export: (...args: never[]) => unknown }>(exporter: T): T {
  return { export: exporter.export.bind(exporter) } as unknown as T;
}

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
  /** One exporter for both spans and metrics: shut down once, after both pipelines. */
  private sharedExporter: { shutdown?(): Promise<void> } | undefined;

  constructor(
    readonly options: ResolvedTelemetryOptions,
    readonly bridge?: OtelApiBridge,
  ) {
    const m = options.metrics;
    const t = options.tracing;
    const traceExporter = t && !bridge ? t.exporter : undefined;
    const shared =
      traceExporter !== undefined && (traceExporter as unknown) === m?.exporter
        ? traceExporter
        : undefined;

    this.sharedExporter = shared;

    if (m) {
      const metrics = (this.metrics = new Metrics(m.cardinalityLimit));

      if (m.exporter)
        this.reader = new PeriodicMetricReader(
          () => metrics.collect(),
          shared ? withoutShutdown(m.exporter) : ownExporter(m.exporter),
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

    if (!t) return;

    const exporter = !traceExporter
      ? undefined
      : shared
        ? withoutShutdown(traceExporter)
        : ownExporter(traceExporter);

    this.processor = exporter
      ? new BatchSpanProcessor(exporter, t.batch, (error, n) => {
          console.warn(
            `[bunavel:telemetry] exporting ${n} span(s) failed:`,
            error instanceof Error ? error.message : error,
          );
        })
      : undefined;
    const processor = this.processor;

    // The moment the processor stops taking spans: those whose end still waits on an async
    // capture hook are lost. Counted once, however shutdown goes or is called again.
    if (processor)
      processor.onClose = () => {
        processor.stats.dropped += this.tracer?.deferred ?? 0;
      };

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

    const shared = this.sharedExporter;

    this.sharedExporter = undefined;

    try {
      await shared?.shutdown?.();
    } catch {}
  }
}
