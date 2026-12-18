import { trimChar, type CallOp } from '@bunavel/core/internal';
import { OtlpTraceExporter } from '../export/otlp-trace-exporter';
import { parseHeaders } from '../export/otlp-http';
import type { KeyValue } from '../export/otlp-json';
import type {
  ResolvedTelemetryOptions,
  ResolvedTracing,
} from '../interfaces/resolved-telemetry-options.interface';
import type { SpanExporter } from '../interfaces/span-exporter.interface';
import type {
  OtlpOptions,
  TelemetryModuleOptions,
  TracingOptions,
} from '../interfaces/telemetry-module-options.interface';
import { DEFAULT_BATCH, DEFAULT_OTLP_ENDPOINT } from '../telemetry.constants';
import { alwaysOn, parentBased, samplerFromName } from '../trace/samplers';
import { buildResource } from './resource';
import { metricsOf } from './resolve-metrics';

export const env = (name: string): string | undefined => {
  const v = process.env[name];

  return v === undefined || v.trim() === '' ? undefined : v.trim();
};

export function envNumber(name: string): number | undefined {
  const v = env(name);

  if (v === undefined) return undefined;

  const n = Number(v);

  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function isExporter(value: unknown): value is SpanExporter {
  return typeof (value as SpanExporter | undefined)?.export === 'function';
}

/** OTLP settings for one signal (`traces`, `metrics`), from options then OTEL_* variables. */
export function otlpSettings(
  o: OtlpOptions,
  signal: 'traces' | 'metrics',
): {
  url: string;
  headers: Record<string, string>;
  protocol: 'http/json' | 'http/protobuf';
  timeoutMs: number;
} {
  const upper = signal.toUpperCase();
  const base = trimChar(
    o.endpoint ?? env('OTEL_EXPORTER_OTLP_ENDPOINT') ?? DEFAULT_OTLP_ENDPOINT,
    '/',
    'end',
  );
  const url = o.url ?? env(`OTEL_EXPORTER_OTLP_${upper}_ENDPOINT`) ?? `${base}/v1/${signal}`;
  const protocolEnv =
    env(`OTEL_EXPORTER_OTLP_${upper}_PROTOCOL`) ?? env('OTEL_EXPORTER_OTLP_PROTOCOL');
  const protocol = o.protocol ?? (protocolEnv === 'http/protobuf' ? 'http/protobuf' : 'http/json');

  if (protocol !== 'http/json' && protocol !== 'http/protobuf')
    throw new Error("TelemetryModule: protocol must be 'http/json' or 'http/protobuf'");

  return {
    url,
    headers: {
      ...parseHeaders(env('OTEL_EXPORTER_OTLP_HEADERS')),
      ...parseHeaders(env(`OTEL_EXPORTER_OTLP_${upper}_HEADERS`)),
      ...o.headers,
    },
    protocol,
    timeoutMs:
      o.timeout ??
      envNumber(`OTEL_EXPORTER_OTLP_${upper}_TIMEOUT`) ??
      envNumber('OTEL_EXPORTER_OTLP_TIMEOUT') ??
      10_000,
  };
}

function tracingOf(
  input: TracingOptions | boolean | undefined,
  resource: KeyValue[],
): ResolvedTracing | undefined {
  if (input === false) return undefined;

  const o: TracingOptions = typeof input === 'object' ? input : {};
  const disabled = env('OTEL_SDK_DISABLED') === 'true' || env('OTEL_TRACES_EXPORTER') === 'none';

  if (o.enabled === false || (o.enabled === undefined && disabled)) return undefined;

  const samplerName = env('OTEL_TRACES_SAMPLER');
  const sampler =
    o.sampler ??
    (samplerName
      ? samplerFromName(samplerName, env('OTEL_TRACES_SAMPLER_ARG'))
      : parentBased(alwaysOn));
  let exporter: SpanExporter | undefined;

  if (o.exporter === false) exporter = undefined;
  else if (isExporter(o.exporter)) exporter = o.exporter;
  else exporter = new OtlpTraceExporter(otlpSettings(o.exporter ?? {}, 'traces'), resource);

  const batch = {
    maxQueueSize:
      o.batch?.maxQueueSize ?? envNumber('OTEL_BSP_MAX_QUEUE_SIZE') ?? DEFAULT_BATCH.maxQueueSize,
    maxExportBatchSize:
      o.batch?.maxExportBatchSize ??
      envNumber('OTEL_BSP_MAX_EXPORT_BATCH_SIZE') ??
      DEFAULT_BATCH.maxExportBatchSize,
    scheduledDelayMillis:
      o.batch?.scheduledDelayMillis ??
      envNumber('OTEL_BSP_SCHEDULE_DELAY') ??
      DEFAULT_BATCH.scheduledDelayMillis,
    exportTimeoutMillis:
      o.batch?.exportTimeoutMillis ??
      envNumber('OTEL_BSP_EXPORT_TIMEOUT') ??
      DEFAULT_BATCH.exportTimeoutMillis,
  };

  for (const [k, v] of Object.entries(batch))
    if (!(typeof v === 'number' && v > 0))
      throw new Error(`TelemetryModule: tracing.batch.${k} must be a positive number`);

  if (batch.maxExportBatchSize > batch.maxQueueSize) batch.maxExportBatchSize = batch.maxQueueSize;

  const i = o.instrument ?? {};
  const ops = new Set<CallOp>(['span']);

  if (i.http !== false) ops.add('http');

  if (i.rpc !== false) ops.add('rpc').add('event');

  if (i.jobs !== false) ops.add('job');

  if (i.schedule !== false) ops.add('schedule');

  if (i.cqrs !== false) ops.add('command').add('query').add('cqrs.event');

  if (i.graphql !== false) ops.add('graphql');

  if (i.fetch !== false) ops.add('fetch');

  return {
    sampler,
    exporter,
    batch,
    ops,
    globalFetch: i.fetch === 'global',
    openTelemetryApi: o.openTelemetryApi ?? 'auto',
  };
}

/** Validates TelemetryModule options and applies the OTEL_* environment and defaults. */
export function resolveOptions(options: TelemetryModuleOptions = {}): ResolvedTelemetryOptions {
  const { serviceName, attributes } = buildResource(options);

  return {
    serviceName,
    resource: attributes,
    tracing: tracingOf(options.tracing, attributes),
    metrics: metricsOf(options.metrics, attributes),
  };
}
