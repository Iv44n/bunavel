import { trimChar, type CallOp } from '@bunavel/core/internal';
import { OtlpTraceExporter } from '../export/otlp-trace-exporter';
import { OtlpWorkerExporter } from '../export/otlp-worker-exporter';
import { lowerCaseHeaders, parseHeaders } from '../export/otlp-http';
import type { KeyValue } from '../export/otlp-json';
import type { OtlpExportSettings } from '../interfaces/otlp-settings.interface';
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
import { captureOf } from './resolve-capture';
import { collapseOf } from './resolve-collapse';
import { buildResource } from './resource';
import { errorsOf } from './resolve-errors';
import { genAiOf } from './resolve-gen-ai';
import { clientsOf } from './resolve-clients';
import { metricsOf } from './resolve-metrics';
import { compileSkip } from './skip-rules';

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

/** Values already warned about, so a misconfigured variable is said once per process. */
const warned = new Set<string>();

/**
 * The first of `names` (the per-signal variable, then the general one) set to a value in
 * `allowed`, case ignored, else `fallback`. A value outside `allowed` is warned about once
 * and skipped, for protocol and compression alike.
 */
function envChoice<T extends string>(names: string[], allowed: readonly T[], fallback: T): T {
  for (const name of names) {
    const value = env(name)?.toLowerCase();

    if (value === undefined) continue;

    if ((allowed as readonly string[]).includes(value)) return value as T;

    if (!warned.has(`${name}=${value}`)) {
      warned.add(`${name}=${value}`);
      console.warn(
        `[bunavel:telemetry] ${name}=${value} is not supported (${allowed.join(' or ')}); ignoring it`,
      );
    }
  }

  return fallback;
}

function isExporter(value: unknown): value is SpanExporter {
  return typeof (value as SpanExporter | undefined)?.export === 'function';
}

/** OTLP settings for one signal (`traces`, `metrics`), from options then OTEL_* variables. */
export function otlpSettings(
  o: OtlpOptions,
  signal: 'traces' | 'metrics',
): Required<OtlpExportSettings> & { worker: boolean } {
  const upper = signal.toUpperCase();
  const base = trimChar(
    o.endpoint ?? env('OTEL_EXPORTER_OTLP_ENDPOINT') ?? DEFAULT_OTLP_ENDPOINT,
    '/',
    'end',
  );
  const url = o.url ?? env(`OTEL_EXPORTER_OTLP_${upper}_ENDPOINT`) ?? `${base}/v1/${signal}`;
  const protocol =
    o.protocol ??
    envChoice(
      [`OTEL_EXPORTER_OTLP_${upper}_PROTOCOL`, 'OTEL_EXPORTER_OTLP_PROTOCOL'],
      ['http/json', 'http/protobuf'],
      'http/json',
    );

  if (protocol !== 'http/json' && protocol !== 'http/protobuf')
    throw new Error("TelemetryModule: protocol must be 'http/json' or 'http/protobuf'");

  const compression =
    o.compression ??
    envChoice(
      [`OTEL_EXPORTER_OTLP_${upper}_COMPRESSION`, 'OTEL_EXPORTER_OTLP_COMPRESSION'],
      ['gzip', 'none'],
      'none',
    );

  if (compression !== 'gzip' && compression !== 'none')
    throw new Error("TelemetryModule: compression must be 'gzip' or 'none'");

  if (o.timeout !== undefined && !(Number.isFinite(o.timeout) && o.timeout > 0))
    throw new Error(
      `TelemetryModule: ${signal === 'traces' ? 'tracing' : 'metrics'}.exporter.timeout must be a positive number`,
    );

  return {
    compression,
    worker: o.worker === true,
    url,
    headers: {
      ...parseHeaders(env('OTEL_EXPORTER_OTLP_HEADERS')),
      ...parseHeaders(env(`OTEL_EXPORTER_OTLP_${upper}_HEADERS`)),
      ...lowerCaseHeaders(o.headers),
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
  else {
    const settings = otlpSettings(o.exporter ?? {}, 'traces');

    exporter = settings.worker
      ? new OtlpWorkerExporter('traces', settings, resource)
      : new OtlpTraceExporter(settings, resource);
  }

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

  if (i.db !== false) ops.add('db');

  if (i.redis !== false) ops.add('redis');

  const capture = captureOf(o.capture);

  return {
    sampler,
    exporter,
    batch,
    ops,
    globalFetch: i.fetch === 'global',
    clients: clientsOf(i),
    openTelemetryApi: o.openTelemetryApi ?? 'auto',
    // Only server spans of HTTP requests carry them.
    capture: ops.has('http') ? capture : undefined,
    skip: compileSkip(o.skip),
    collapse: collapseOf(o.collapse, batch.maxQueueSize),
    errors: errorsOf(o.errors),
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
    genAi: genAiOf(options.genAi),
  };
}
