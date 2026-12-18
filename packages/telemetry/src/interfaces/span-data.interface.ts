import type { AttributeValue } from '@bunavel/core/internal';

/** OpenTelemetry span kinds, as OTLP numbers them. */
export const SpanKind = {
  INTERNAL: 1,
  SERVER: 2,
  CLIENT: 3,
  PRODUCER: 4,
  CONSUMER: 5,
} as const;
export type SpanKind = (typeof SpanKind)[keyof typeof SpanKind];

/** Span status codes, as OTLP numbers them. */
export const SpanStatusCode = { UNSET: 0, OK: 1, ERROR: 2 } as const;
export type SpanStatusCode = (typeof SpanStatusCode)[keyof typeof SpanStatusCode];

export type SpanAttributes = Record<string, AttributeValue>;

export interface SpanEvent {
  name: string;
  /** Bun.nanoseconds() when it happened. */
  timeNs: number;
  attributes?: SpanAttributes;
}

export interface SpanLink {
  traceId: string;
  spanId: string;
  /** The linked span's trace flags (sampled: 1), when known. */
  traceFlags?: number;
  traceState?: string;
  attributes?: SpanAttributes;
}

/** An ended span, as exporters get it. Times are Bun.nanoseconds() values (see `toUnixNano`). */
export interface SpanData {
  readonly name: string;
  readonly kind: SpanKind;
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | undefined;
  /** Whether the parent came from another process (an incoming traceparent): OTLP flag 0x200. */
  readonly parentRemote?: boolean;
  readonly traceState: string | undefined;
  readonly traceFlags: number;
  readonly startNs: number;
  readonly endNs: number;
  /**
   * The epoch offset (core's originMs()) when the span started: its times are converted with
   * it, so a re-anchor of the clock between start, end and export moves neither.
   */
  readonly originMs?: number;
  readonly attributes: SpanAttributes;
  readonly events: readonly SpanEvent[];
  readonly links: readonly SpanLink[];
  readonly status: { code: SpanStatusCode; message?: string };
  readonly droppedAttributes: number;
  readonly droppedEvents: number;
  /**
   * @internal Kept even when the export queue is full (the oldest span goes instead): the
   * span of an error that escaped to the process.
   */
  readonly priority?: boolean;
}
