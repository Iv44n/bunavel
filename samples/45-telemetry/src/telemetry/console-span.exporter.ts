import { SpanKind, type ExportResult, type SpanExporter } from 'bunavel/telemetry';
import type { SpanData } from 'bunavel/telemetry';

const KINDS = Object.fromEntries(Object.entries(SpanKind).map(([name, n]) => [n, name]));

/**
 * Prints each ended span on one line, for running the sample without a collector. Any object
 * with `export(spans)` is an exporter; in production the OTLP exporter sends them to a collector.
 */
export class ConsoleSpanExporter implements SpanExporter {
  export(spans: readonly SpanData[]): Promise<ExportResult> {
    for (const span of spans) {
      const ms = ((span.endNs - span.startNs) / 1e6).toFixed(2);
      const parent = span.parentSpanId ? ` parent=${span.parentSpanId}` : '';

      console.log(
        `span ${KINDS[span.kind]} "${span.name}" ${ms}ms trace=${span.traceId} id=${span.spanId}${parent}`,
      );
    }

    return Promise.resolve({ ok: true });
  }
}
