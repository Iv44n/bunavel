import type { ModuleImport, Token } from '@bunavel/core';
import type { AttributeValue } from '@bunavel/core/internal';
import type { MetricExporter } from '../export/metric-reader';
import type { OtlpCompression, OtlpProtocol } from './otlp-settings.interface';
import type { GenAiOptions } from './gen-ai-options.interface';
import type { HttpCaptureOptions } from './http-capture-options.interface';
import type { ErrorTrackingOptions } from './error-tracking-options.interface';
import type { Sampler } from './sampler.interface';
import type { SpanCollapseOptions } from './span-collapse.interface';
import type { SpanSkipRule } from './span-skip.interface';
import type { SpanExporter } from './span-exporter.interface';

export interface OtlpOptions {
  /** The collector's base URL. Default: OTEL_EXPORTER_OTLP_ENDPOINT, else `http://localhost:4318`. */
  endpoint?: string;
  /** The full traces URL (overrides `endpoint` + `/v1/traces`). Default: OTEL_EXPORTER_OTLP_TRACES_ENDPOINT. */
  url?: string;
  /** Request headers (an API key). Default: OTEL_EXPORTER_OTLP_HEADERS. */
  headers?: Record<string, string>;
  /** `'http/json'` (default) or `'http/protobuf'`. Default: OTEL_EXPORTER_OTLP_PROTOCOL. */
  protocol?: OtlpProtocol;
  /** ms one export request may take. Default: OTEL_EXPORTER_OTLP_TIMEOUT, else 10 000. */
  timeout?: number;
  /**
   * Request body compression: `'gzip'` sends `Content-Encoding: gzip` (worth it to a remote or
   * hosted endpoint), `'none'` sends the body as is. Default: OTEL_EXPORTER_OTLP_TRACES_COMPRESSION
   * / _METRICS_COMPRESSION, then OTEL_EXPORTER_OTLP_COMPRESSION, else `'none'`.
   */
  compression?: OtlpCompression;
  /**
   * Encode and send in a Bun Worker, off the main thread: the main thread only hands each
   * batch over. Batching, retries and flush on shutdown stay as they are; traces and metrics
   * share one worker, which never keeps the process alive while idle (it does while an export
   * is in flight, so a flush on shutdown completes). Default false.
   */
  worker?: boolean;
}

export interface BatchOptions {
  /** Spans held at most; past it new ones are dropped (counted). OTEL_BSP_MAX_QUEUE_SIZE, 2048. */
  maxQueueSize: number;
  /** Spans per export. OTEL_BSP_MAX_EXPORT_BATCH_SIZE, 512. */
  maxExportBatchSize: number;
  /** ms between exports. OTEL_BSP_SCHEDULE_DELAY, 5000. */
  scheduledDelayMillis: number;
  /** ms an export may take, retries included. OTEL_BSP_EXPORT_TIMEOUT, 30 000. */
  exportTimeoutMillis: number;
}

/** Which calls get spans. All on by default. */
export interface TracingInstrumentation {
  http?: boolean;
  rpc?: boolean;
  jobs?: boolean;
  schedule?: boolean;
  cqrs?: boolean;
  graphql?: boolean;
  /** `trace.fetch()` (and globalThis.fetch when `'global'`). Default true: the helper only. */
  fetch?: boolean | 'global';
}

export interface TracingOptions {
  /** Default true (false with OTEL_SDK_DISABLED=true or OTEL_TRACES_EXPORTER=none). */
  enabled?: boolean;
  /** Default: OTEL_TRACES_SAMPLER / _ARG, else parent-based always-on. */
  sampler?: Sampler;
  /** Where spans go: OTLP over HTTP (default), your own exporter, or `false` for none. */
  exporter?: OtlpOptions | SpanExporter | false;
  batch?: Partial<BatchOptions>;
  instrument?: TracingInstrumentation;
  /**
   * Listed request and response headers on HTTP server spans, and hooks to add more. Default:
   * nothing captured. Bodies are never captured automatically.
   */
  capture?: HttpCaptureOptions | false;
  /**
   * Report spans through `@opentelemetry/api` when the app uses the OpenTelemetry SDK:
   * `'auto'` (default) when the package can be imported and a tracer provider is registered;
   * pass the API module itself to use it directly; `false` never.
   */
  openTelemetryApi?: 'auto' | false | object;
  /**
   * Spans never recorded, decided as they start: a health check, OPTIONS requests. A skipped
   * span's children are skipped too; a call that crosses a carrier (a queue job, a message,
   * another service) starts unsampled, which a parent-based sampler (the default) follows.
   * Default: none.
   */
  skip?: SpanSkipRule | readonly SpanSkipRule[];
  /**
   * Runs of identical sibling spans (an N+1 query loop) folded into one summary span after the
   * first `keep`. Off by default: `true` or options turn it on.
   */
  collapse?: SpanCollapseOptions | boolean;
  /**
   * How errors recorded on spans are described: cause chains (on), source context (off),
   * and spans for errors that escape to the process: `uncaughtException` (on),
   * `unhandledRejection` (off unless asked).
   */
  errors?: ErrorTrackingOptions;
}

export interface PrometheusOptions {
  /** Path of the text endpoint. Default `/metrics`. */
  path?: string;
  /** Serve it on a port of its own (Bun.serve) instead of the app's server. */
  port?: number;
  /** Host for that port. Default `0.0.0.0`. */
  hostname?: string;
}

/** Which calls get automatic metrics. All on by default. */
export interface MetricsInstrumentation {
  http?: boolean;
  rpc?: boolean;
  jobs?: boolean;
  /** Scheduled runs and CQRS handlers. */
  handlers?: boolean;
  fetch?: boolean;
  /** Event loop delay, memory, CPU time, uptime. */
  runtime?: boolean;
  /** Health checks' status (`health.status`, `health.check.status`), with bunavel/health. */
  health?: boolean;
}

export interface MetricsOptions {
  /** Default true (false with OTEL_SDK_DISABLED=true). */
  enabled?: boolean;
  /**
   * OTLP export every `interval` ms: options, your own exporter, or `false`. Default: OTLP
   * when OTEL_EXPORTER_OTLP_ENDPOINT (or _METRICS_ENDPOINT) is set, or OTEL_METRICS_EXPORTER=otlp.
   */
  exporter?: OtlpOptions | MetricExporter | false;
  /** ms between exports. Default OTEL_METRIC_EXPORT_INTERVAL, else 60 000. */
  interval?: number;
  /** A Prometheus text endpoint: on by default at `/metrics`; `false` turns it off. */
  prometheus?: PrometheusOptions | boolean;
  instrument?: MetricsInstrumentation;
  /** Series per instrument before new ones go to one overflow series. Default 2000. */
  cardinalityLimit?: number;
}

export interface TelemetryModuleOptions {
  /** `service.name`. Default: OTEL_SERVICE_NAME, else OTEL_RESOURCE_ATTRIBUTES', else `unknown_service:bun`. */
  serviceName?: string;
  serviceVersion?: string;
  /** More resource attributes, after OTEL_RESOURCE_ATTRIBUTES. */
  resource?: Record<string, AttributeValue>;
  tracing?: TracingOptions | boolean;
  metrics?: MetricsOptions | boolean;
  /**
   * LLM calls made with `trace.fetch()` (or the patched global fetch) get GenAI attributes
   * and metrics. Default true; `false` turns recognition off.
   */
  genAi?: GenAiOptions | boolean;
}

export interface TelemetryModuleAsyncOptions {
  imports?: ModuleImport[];
  inject?: Token[];
  useFactory: (...deps: never[]) => TelemetryModuleOptions | Promise<TelemetryModuleOptions>;
}
