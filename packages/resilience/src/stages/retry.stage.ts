import { currentCall } from '@bunavel/core/internal';
import type { Hooks } from '../interfaces/hooks.interface';
import type { ResolvedRetry } from '../interfaces/resolved-stages.interface';
import type { Stages } from '../interfaces/stages.interface';
import type { Fn } from '../resilience.types';
import { isClientError } from '../utils/is-client-error';
import { isRejection } from '../utils/is-rejection';
import { sleep } from '../utils/sleep';
import { attemptOnce } from './circuit-breaker.stage';

function shouldRetry(
  error: unknown,
  attempt: number,
  retry: ResolvedRetry,
  parent: AbortSignal | undefined,
): boolean {
  if (parent?.aborted || currentCall()?.aborted || isRejection(error)) return false;

  return retry.retryIf ? retry.retryIf(error, attempt) : !isClientError(error);
}

/**
 * Runs `fn` through the stages. Each attempt passes the breaker (so every attempt is recorded,
 * and an open breaker stops the retries), takes a rate-limit token and a bulkhead slot (not
 * held during backoff), and runs under its own timeout.
 */
export async function runStages<T>(
  s: Stages,
  hooks: Hooks,
  fn: Fn<T>,
  parent: AbortSignal | undefined,
  source: string | undefined,
  /** Checked before each retry: false ends the call with the error at hand (e.g. a consumed body). */
  canRetry?: () => boolean,
): Promise<T> {
  const retry = s.retry;

  if (!retry || retry.attempts === 1) return attemptOnce(s, hooks, fn, 1, parent, source);

  for (let attempt = 1; ; attempt++) {
    let result: T;

    try {
      result = await attemptOnce(s, hooks, fn, attempt, parent, source);
    } catch (error) {
      if (
        attempt >= retry.attempts ||
        !shouldRetry(error, attempt, retry, parent) ||
        (canRetry !== undefined && !canRetry())
      )
        throw error;

      await backoff(s, hooks, retry, attempt, error, parent, source);
      continue;
    }

    if (
      retry.retryOnResult !== undefined &&
      attempt < retry.attempts &&
      !currentCall()?.aborted &&
      retry.retryOnResult(result, attempt) &&
      (canRetry === undefined || canRetry())
    ) {
      await backoff(s, hooks, retry, attempt, undefined, parent, source);
      continue;
    }

    return result;
  }
}

function backoff(
  s: Stages,
  hooks: Hooks,
  retry: ResolvedRetry,
  attempt: number,
  error: unknown,
  parent: AbortSignal | undefined,
  source: string | undefined,
): Promise<void> {
  const delayMs = retry.delay(attempt, error);

  hooks.emit({ type: 'retry', policy: s.label, source, attempt, delayMs, error });

  // The wait ends when the caller's signal or the call it runs in aborts.
  return sleep(delayMs, parent, currentCall());
}
