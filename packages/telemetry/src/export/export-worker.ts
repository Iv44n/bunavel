// The export worker's entry (a Bun Worker): encodes each batch it is handed and POSTs it,
// one attempt per request. Batching, retries and deadlines stay on the main thread.
import type {
  ExportWorkerMessage,
  ExportWorkerReply,
  ExportWorkerRequest,
} from '../interfaces/export-worker.interface';
import type { ExportResult } from '../interfaces/span-exporter.interface';
import { parseJob } from './export-worker-codec';
import { encodeOtlp } from './otlp-encode';
import { postOtlp } from './otlp-http';

interface WorkerScope {
  onmessage: ((event: MessageEvent<ExportWorkerRequest>) => void) | null;
  postMessage(message: ExportWorkerMessage): void;
}

const scope = globalThis as unknown as WorkerScope;
const inFlight = new Map<number, AbortController>();

function reply(id: number, result: ExportResult): ExportWorkerReply {
  if (result.ok) return { type: 'result', id, ok: true, retryable: false };

  const { error } = result;

  return {
    type: 'result',
    id,
    ok: false,
    retryable: result.retryable,
    retryAfterMs: result.retryAfterMs,
    error: error instanceof Error ? error.message : String(error),
  };
}

async function run(request: Extract<ExportWorkerRequest, { type: 'export' }>): Promise<void> {
  const controller = new AbortController();
  let result: ExportResult;

  inFlight.set(request.id, controller);

  try {
    const job = parseJob(request.text, request.revive);
    const { body, contentType } = encodeOtlp(job, job.resource, job.settings.protocol, job.origin);

    result = await postOtlp(job.settings, body, contentType, controller.signal);
  } catch (error) {
    result = { ok: false, retryable: false, error };
  } finally {
    inFlight.delete(request.id);
  }

  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- the worker scope, not a window
  scope.postMessage(reply(request.id, result));
}

// Installed before any await, so no message is dropped.
scope.onmessage = (event) => {
  const message = event.data;

  if (message.type === 'abort') inFlight.get(message.id)?.abort();
  else void run(message);
};

// Loaded: the main thread knows the worker runs (a failure before this means it can't).
// oxlint-disable-next-line unicorn/require-post-message-target-origin -- the worker scope, not a window
scope.postMessage({ type: 'ready' });
