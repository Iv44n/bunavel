import type { CallOp } from '@bunavel/core/internal';
import { type MetricExporter, OtlpMetricExporter } from '../export/metric-reader';
import type { KeyValue } from '../export/otlp-json';
import { OtlpWorkerExporter } from '../export/otlp-worker-exporter';
import type { ResolvedMetrics } from '../interfaces/resolved-telemetry-options.interface';
import type { MetricsOptions } from '../interfaces/telemetry-module-options.interface';
import { env, envNumber, otlpSettings } from './resolve-options';

function isExporter(value: unknown): value is MetricExporter {
  return typeof (value as MetricExporter | undefined)?.export === 'function';
}

/** Metrics options with OTEL_* variables and defaults applied; undefined when off. */
export function metricsOf(
  input: MetricsOptions | boolean | undefined,
  resource: KeyValue[],
): ResolvedMetrics | undefined {
  if (input === false) return undefined;

  const o: MetricsOptions = typeof input === 'object' ? input : {};
  const disabled = env('OTEL_SDK_DISABLED') === 'true';

  if (o.enabled === false || (o.enabled === undefined && disabled)) return undefined;

  // OTLP export when asked for, or when an endpoint is configured (and not turned off).
  const named = env('OTEL_METRICS_EXPORTER');
  const wanted =
    named === 'otlp' ||
    (named !== 'none' &&
      (env('OTEL_EXPORTER_OTLP_ENDPOINT') !== undefined ||
        env('OTEL_EXPORTER_OTLP_METRICS_ENDPOINT') !== undefined));
  let exporter: MetricExporter | undefined;

  if (o.exporter === false) exporter = undefined;
  else if (isExporter(o.exporter)) exporter = o.exporter;
  else if (o.exporter !== undefined || wanted) {
    const settings = otlpSettings(o.exporter ?? {}, 'metrics');

    exporter = settings.worker
      ? new OtlpWorkerExporter('metrics', settings, resource)
      : new OtlpMetricExporter(settings, resource);
  }

  const interval = o.interval ?? envNumber('OTEL_METRIC_EXPORT_INTERVAL') ?? 60_000;
  const timeout = envNumber('OTEL_METRIC_EXPORT_TIMEOUT') ?? 30_000;

  if (!(interval > 0))
    throw new Error('TelemetryModule: metrics.interval must be a positive number');

  // Opt-in: the endpoint is unauthenticated; on its own port it can stay private.
  const p = o.prometheus ?? false;
  const prometheus = p === false ? undefined : { path: '/metrics', ...(p === true ? {} : p) };

  if (prometheus && !prometheus.path.startsWith('/'))
    throw new Error("TelemetryModule: metrics.prometheus.path must start with '/'");

  const i = o.instrument ?? {};
  const ops = new Set<CallOp>();

  if (i.http !== false) ops.add('http');

  if (i.rpc !== false) ops.add('rpc').add('event');

  if (i.jobs !== false) ops.add('job');

  if (i.handlers !== false) ops.add('schedule').add('command').add('query').add('cqrs.event');

  if (i.fetch !== false) ops.add('fetch');

  const cardinalityLimit = o.cardinalityLimit ?? 2000;

  if (!(Number.isInteger(cardinalityLimit) && cardinalityLimit > 0))
    throw new Error('TelemetryModule: metrics.cardinalityLimit must be a positive integer');

  return {
    exporter,
    interval,
    timeout,
    prometheus,
    ops,
    runtime: i.runtime !== false,
    health: i.health !== false,
    cardinalityLimit,
  };
}
