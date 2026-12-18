import type { SpanData } from './span-data.interface';

export type ExportResult =
  { ok: true } | { ok: false; retryable: boolean; retryAfterMs?: number; error: unknown };

/** Sends batches of ended spans somewhere: OTLP/HTTP, memory (tests), your own backend. */
export interface SpanExporter {
  /** One batch; `signal` aborts when the batch's export timeout passes. Never throws. */
  export(spans: readonly SpanData[], signal: AbortSignal): Promise<ExportResult>;
  /**
   * Called once, at the end: after the last export (of spans and metrics both, for an exporter
   * that does both).
   */
  shutdown?(): Promise<void>;
}
