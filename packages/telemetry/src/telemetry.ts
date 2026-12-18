import type { Instrumentation } from '@bunavel/core/internal';
import type { OtelApiBridge } from './bridge/otel-api-bridge';
import { BatchSpanProcessor } from './export/batch-span-processor';
import { CollapseSpanProcessor } from './export/collapse-span-processor';
import { PeriodicMetricReader } from './export/metric-reader';
import { OtlpWorkerExporter } from './export/otlp-worker-exporter';
import type { ResolvedTelemetryOptions } from './interfaces/resolved-telemetry-options.interface';
import type { TelemetryStats } from './interfaces/telemetry-stats.interface';
import { Metrics } from './metrics/metrics';
import { DEFAULT_SPAN_LIMITS } from './telemetry.constants';
import { Tracer } from './trace/tracer';

export type { TelemetryStats };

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
 * short-lived process exits, `stats` for exported, dropped, failed, collapsed and skipped
 * span counts. With `tracing.collapse` on, ended spans pass the collapse stage first.
 */
export class Telemetry {
  readonly tracer: Tracer | undefined;
  readonly processor: BatchSpanProcessor | undefined;
  /** Folds runs of identical siblings ahead of `processor` (`tracing.collapse`). */
  readonly collapser: CollapseSpanProcessor | undefined;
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

    if (bridge && t.collapse)
      console.warn(
        '[bunavel:telemetry] tracing.collapse is set, but spans go through the OpenTelemetry SDK: collapsing is off (set openTelemetryApi: false to use it)',
      );

    const collapser = (this.collapser =
      processor && t.collapse
        ? new CollapseSpanProcessor(
            t.collapse,
            (span) => processor.onEnd(span),
            // What waits for room in the queue: a few queues' worth, so a burst of summaries
            // fits, bounded by the batch settings.
            {
              maxOutbox: Math.max(t.batch.maxQueueSize * 4, 2048),
              maxPending: t.collapse.maxHeld,
              maxRuns: t.collapse.maxRuns,
            },
            () => processor.room,
          )
        : undefined);

    this.tracer = new Tracer(
      t.sampler,
      DEFAULT_SPAN_LIMITS,
      collapser ? (span) => collapser.onEnd(span) : processor && ((span) => processor.onEnd(span)),
      bridge,
      { skip: t.skip },
      t.errors,
    );
  }

  get stats(): TelemetryStats {
    return {
      ...(this.processor?.stats ?? { exported: 0, dropped: 0, failed: 0 }),
      collapsed: this.collapser?.collapsed ?? 0,
      skipped: this.tracer?.skipped ?? 0,
      collapseRunsFull: this.collapser?.runsFull ?? 0,
      collapseGraceCut: this.collapser?.graceCut ?? 0,
    };
  }

  /** Exports every ended span (open collapse runs summarised), and the metrics, now. */
  async forceFlush(timeoutMs?: number): Promise<void> {
    await Promise.all([this.flushSpans(timeoutMs, false), this.reader?.flush()]);
  }

  async shutdown(timeoutMs?: number): Promise<void> {
    await Promise.all([this.flushSpans(timeoutMs, true), this.reader?.shutdown(timeoutMs)]);

    const shared = this.sharedExporter;

    this.sharedExporter = undefined;

    try {
      await shared?.shutdown?.();
    } catch {}
  }

  /**
   * Flushes the collapse stage into the processor, exporting between chunks so its summaries
   * never overflow the queue, then flushes (or shuts down) the processor, within one timeout.
   * @internal Spans only: the exit flush after an uncaught error uses it.
   */
  async flushSpans(timeoutMs: number | undefined, closing: boolean): Promise<void> {
    const processor = this.processor;

    if (!processor) return;

    const total = timeoutMs ?? this.options.tracing!.batch.exportTimeoutMillis;
    // Monotonic, as the processor's own deadlines: a wall-clock step can't stretch or cut it.
    const deadline = Bun.nanoseconds() + total * 1e6;
    // Whole milliseconds, 1 at least: what the processor reports reads sensibly.
    const left = () => Math.max(1, Math.ceil((deadline - Bun.nanoseconds()) / 1e6));
    const out = () => Bun.nanoseconds() >= deadline;
    const collapser = this.collapser;

    if (collapser) {
      // Shutting down: pass-through from here, so a span ending while the processor
      // flushes isn't held past it.
      if (closing) collapser.shutdown();
      else collapser.flush();

      while (!collapser.outbox.drain() && !out()) {
        await processor.forceFlush(left());

        // No room after a flush: the processor is closed, and no pass would make progress.
        if (processor.room <= 0) break;
      }

      // What can't go in (closed processor) is dropped and counted; out of time, the rest goes
      // in anyway, and the processor counts what it has no room for.
      if (processor.room <= 0) processor.stats.dropped += collapser.outbox.discard();
      else collapser.outbox.drain(true);
    }

    // Out of time: a flush or a shutdown with no time left (0 ms), so what's queued is reported
    // as failed rather than left.
    const budget = out() ? 0 : left();

    await (closing ? processor.shutdown(budget) : processor.forceFlush(budget));
  }
}
