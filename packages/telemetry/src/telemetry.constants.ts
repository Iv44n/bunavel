import { InjectionToken } from '@bunavel/core';
import { version } from '../package.json' with { type: 'json' };
import type { ResolvedTelemetryOptions } from './interfaces/resolved-telemetry-options.interface';

export const TELEMETRY_OPTIONS = new InjectionToken<ResolvedTelemetryOptions>('TELEMETRY_OPTIONS');

/** Read from package.json; Bun inlines the value when bundling or compiling. */
export const TELEMETRY_VERSION = version;

/** The instrumentation scope on exported spans and metrics. */
export const TELEMETRY_SCOPE = { name: 'bunavel', version: TELEMETRY_VERSION };

/** OpenTelemetry's batch span processor defaults (OTEL_BSP_*). */
export const DEFAULT_BATCH = {
  maxQueueSize: 2048,
  maxExportBatchSize: 512,
  scheduledDelayMillis: 5000,
  exportTimeoutMillis: 30_000,
};

/** OpenTelemetry's span limits defaults (OTEL_SPAN_*). */
export const DEFAULT_SPAN_LIMITS = {
  attributeCount: 128,
  eventCount: 128,
  attributeValueLength: Infinity,
};

/** Export retries: attempts, first delay and cap (exponential, with jitter). */
export const RETRY = { attempts: 5, initialMs: 1000, maxMs: 5000 };

export const DEFAULT_OTLP_ENDPOINT = 'http://localhost:4318';
