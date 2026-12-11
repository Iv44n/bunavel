import type { ExportResult } from '../interfaces/span-exporter.interface';
import { RETRY } from '../telemetry.constants';

/**
 * Runs `attempt` until it succeeds, fails for good, or `deadline` (a Bun.nanoseconds() value)
 * passes: exponential backoff from RETRY.initialMs to RETRY.maxMs with full jitter, or the
 * server's Retry-After. Each attempt gets an AbortSignal for the time left, which `stop`
 * (a flush or shutdown out of time) also aborts; no retry starts after it.
 */
export async function withRetry(
  attempt: (signal: AbortSignal) => Promise<ExportResult>,
  deadline: number,
  sleep: (ms: number) => Promise<void> = Bun.sleep,
  stop?: AbortSignal,
  /** At most this many attempts (shutdown and forceFlush make one). */
  attempts: number = RETRY.attempts,
): Promise<ExportResult> {
  let delay = RETRY.initialMs;
  let last: ExportResult = { ok: false, retryable: false, error: new Error('export timed out') };

  for (let i = 0; i < attempts; i++) {
    const left = (deadline - Bun.nanoseconds()) / 1e6;

    if (left <= 0 || stop?.aborted) break;

    const timeout = AbortSignal.timeout(Math.max(1, left));

    last = await attempt(stop ? AbortSignal.any([timeout, stop]) : timeout);

    if (last.ok || !last.retryable || i + 1 >= attempts) return last;

    const wait = last.retryAfterMs ?? Math.random() * delay;

    delay = Math.min(delay * 2, RETRY.maxMs);

    if ((deadline - Bun.nanoseconds()) / 1e6 <= wait || stop?.aborted) break;

    await sleep(wait);
  }

  return last;
}
