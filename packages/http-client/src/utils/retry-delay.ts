import type { HttpClientError } from '../errors/http-client.error';
import type { ResolvedHttpRetry } from '../interfaces/resolved-http-retry.interface';
import { parseRetryAfter } from './parse-retry-after';

/**
 * The wait before retrying after `attempt` failed with `error`, or undefined to stop. Only
 * timeouts, network errors and statuses are retried; `retryIf` decides in place of the
 * default checks. A `Retry-After` on the response is the wait, unless it is longer than
 * `maxRetryAfter`, which ends the retries; else the backoff decides.
 */
export function retryDelay(
  retry: ResolvedHttpRetry,
  error: HttpClientError,
  attempt: number,
): number | undefined {
  if (error.code !== 'TIMEOUT' && error.code !== 'NETWORK' && error.code !== 'HTTP_STATUS')
    return undefined;

  const wanted = retry.retryIf
    ? retry.retryIf(error, attempt)
    : error.code !== 'HTTP_STATUS' || retry.statuses.has(error.status ?? 0);

  if (!wanted) return undefined;

  const after = parseRetryAfter(error.response?.headers.get('retry-after') ?? null);

  if (after !== undefined) return after > retry.maxRetryAfterMs ? undefined : after;

  return retry.delay(attempt, error);
}
