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

/**
 * What identifies a span for collapsing, with its name and kind: a span needs one of these to
 * be folded (attributes it lacks are ignored). A list inside is a group that identifies only
 * when all of it is present (an operation on a collection). OpenTelemetry's names, and the
 * older `db.statement`.
 */
export const COLLAPSE_KEY_ATTRIBUTES: ReadonlyArray<string | readonly string[]> = Object.freeze([
  'db.query.text',
  'db.query.summary',
  'db.statement',
  'db.stored_procedure.name',
  Object.freeze(['db.operation.name', 'db.collection.name']),
  'http.route',
  'url.template',
  'url.full',
  'rpc.method',
  'messaging.destination.name',
  'graphql.operation.name',
  'code.function.name',
  'bunavel.cqrs.handler',
]);

/**
 * Attributes that only refine the key (two databases, two hosts): never enough on their own,
 * so spans with only these (query capture off) are never folded.
 */
export const COLLAPSE_QUALIFIER_ATTRIBUTES: readonly string[] = Object.freeze([
  'db.system.name',
  'db.system',
  'db.namespace',
  'db.operation.name',
  'db.collection.name',
  'http.request.method',
  'server.address',
  'server.port',
  'rpc.system',
  'rpc.service',
  'messaging.system',
  'messaging.operation.type',
  'messaging.operation.name',
  'graphql.operation.type',
]);

/** Identical siblings kept in full before the rest are folded. */
export const DEFAULT_COLLAPSE_KEEP = 5;

/**
 * How much the collapse stage holds: runs (parent and key) tracked at once (past it, new runs
 * aren't collapsed), and fold candidates held per run and in all (past the per-run cap the
 * run's oldest settles at once, past the total the oldest held in any run: its grace cut short).
 */
export const COLLAPSE_LIMITS = {
  maxRuns: 50_000,
  maxPendingPerRun: 512,
  /** The least default for `collapse.maxHeld` (else 4 batch queues). */
  maxPending: 8192,
  /**
   * Spans waiting for room in the batch queue (summaries, released candidates). Default only:
   * Telemetry sizes it from batch.maxQueueSize (4 queues, 2048 at least).
   */
  maxOutbox: 20_000,
  /** Recently ended span ids remembered, so a late child's run knows its parent ended. */
  maxRecentEnds: 16_384,
};

/**
 * When collapse runs are settled and summarised: a fold candidate is held `graceMs` (a child
 * may still start under it); a run idle `idleMs` closes (its parent may never end here); one
 * folding for `maxAgeMs`, or past `maxFolded` spans, sends a summary and goes on.
 */
export const COLLAPSE_TIMING = { graceMs: 500, idleMs: 30_000, maxAgeMs: 30_000, maxFolded: 1000 };

/** Attributes of a summary span. */
export const COLLAPSED = {
  count: 'bunavel.collapsed.count',
  runCount: 'bunavel.collapsed.run.count',
  runErrors: 'bunavel.collapsed.run.errors',
  totalNs: 'bunavel.collapsed.run.duration.total_ns',
  minNs: 'bunavel.collapsed.run.duration.min_ns',
  maxNs: 'bunavel.collapsed.run.duration.max_ns',
} as const;
