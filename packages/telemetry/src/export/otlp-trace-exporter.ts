import type { OtlpExportSettings } from '../interfaces/otlp-settings.interface';
import type { SpanData } from '../interfaces/span-data.interface';
import type { ExportResult, SpanExporter } from '../interfaces/span-exporter.interface';
import { encodeOtlp } from './otlp-encode';
import { postOtlp } from './otlp-http';
import type { KeyValue } from './otlp-json';

/**
 * OTLP/HTTP span export over fetch: JSON (default) or protobuf, gzipped when `compression`
 * is `'gzip'`, to `{endpoint}/v1/traces`.
 */
export class OtlpTraceExporter implements SpanExporter {
  constructor(
    private readonly options: OtlpExportSettings,
    private readonly resource: KeyValue[],
  ) {}

  export(spans: readonly SpanData[], signal: AbortSignal): Promise<ExportResult> {
    const { body, contentType } = encodeOtlp(
      { signal: 'traces', items: spans },
      this.resource,
      this.options.protocol,
    );

    return postOtlp(this.options, body, contentType, signal);
  }
}

/** Keeps spans in memory, for tests: `exporter.spans`, `exporter.find(name)`, `exporter.reset()`. */
export class InMemorySpanExporter implements SpanExporter {
  readonly spans: SpanData[] = [];

  export(spans: readonly SpanData[]): Promise<ExportResult> {
    this.spans.push(...spans);

    return Promise.resolve({ ok: true });
  }

  find(name: string | RegExp): SpanData | undefined {
    return this.spans.find((s) => (typeof name === 'string' ? s.name === name : name.test(s.name)));
  }

  reset(): void {
    this.spans.length = 0;
  }
}
