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

/**
 * zlib level for gzipped OTLP bodies. On a 512-span JSON batch, 3 came within 1% of the size
 * of zlib's default (6) in about 60% of the time; 1 was faster still but 60% larger.
 */
export const OTLP_GZIP_LEVEL = 3;

/** Headers whose value is always `[redacted]` on a span, even when listed for capture. */
export const ALWAYS_REDACTED_HEADERS = [
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-csrf-token',
  'x-xsrf-token',
  'x-csrftoken',
  // Browsers can't set headers on a WebSocket: tokens travel as subprotocols.
  'sec-websocket-protocol',
];

/** Characters of one header value put on a span. */
export const MAX_CAPTURED_HEADER = 1024;

/** ms an `onResponse` hook's promise is waited for before its span ends without it. */
export const CAPTURE_HOOK_TIMEOUT_MS = 1000;
