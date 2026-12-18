import type { OtlpPayload } from '../export/otlp-encode';
import type { KeyValue } from '../export/otlp-json';
import type { OtlpExportSettings } from './otlp-settings.interface';

/** One export for the export worker: encode `items`, then POST them (one attempt). */
export type ExportWorkerJob = OtlpPayload & {
  settings: OtlpExportSettings;
  resource: KeyValue[];
  /** The main thread's epoch offset (core's originMs()): its Bun.nanoseconds() differ. */
  origin: number;
};

/**
 * What the main thread posts to the export worker: primitives only, so Bun's fast path for
 * simple objects skips structured clone. An export carries its job as JSON text (see
 * serializeJob()); an abort stops the export `id` the worker is sending.
 */
export type ExportWorkerRequest =
  { type: 'export'; id: number; text: string; revive: boolean } | { type: 'abort'; id: number };

/** What the export worker posts back: `ready` once loaded, then each export's result. */
export type ExportWorkerMessage = { type: 'ready' } | ExportWorkerReply;

/** One export's ExportResult, its error as a message. */
export interface ExportWorkerReply {
  type: 'result';
  id: number;
  ok: boolean;
  retryable: boolean;
  retryAfterMs?: number;
  error?: string;
}
