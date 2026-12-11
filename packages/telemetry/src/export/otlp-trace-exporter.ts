import type { SpanData } from '../interfaces/span-data.interface';
import type { ExportResult, SpanExporter } from '../interfaces/span-exporter.interface';
import type { OtlpOptions } from '../interfaces/telemetry-module-options.interface';
import type { KeyValue } from './otlp-json';
import { encodeSpansJson } from './otlp-span-json';
import { encodeSpansProto } from './otlp-proto';
import { postOtlp } from './otlp-http';

/** OTLP/HTTP span export over fetch: JSON (default) or protobuf, to `{endpoint}/v1/traces`. */
export class OtlpTraceExporter implements SpanExporter {
  constructor(
    private readonly options: Required<Pick<OtlpOptions, 'url' | 'headers' | 'protocol'>> & {
      timeoutMs: number;
    },
    private readonly resource: KeyValue[],
  ) {}

  export(spans: readonly SpanData[], signal: AbortSignal): Promise<ExportResult> {
    const proto = this.options.protocol === 'http/protobuf';
    const body = proto
      ? encodeSpansProto(spans, this.resource)
      : encodeSpansJson(spans, this.resource);

    return postOtlp(
      this.options.url,
      this.options.headers,
      body,
      proto ? 'application/x-protobuf' : 'application/json',
      this.options.timeoutMs,
      signal,
    );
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
