import { resolveRetry, toTimerMs } from '@bunavel/resilience/internal';
import {
  DEFAULT_ATTEMPTS,
  DEFAULT_MAX_RETRY_AFTER,
  IDEMPOTENT_METHODS,
  RETRY_STATUSES,
} from '../http-client.constants';
import type { HttpMethod } from '../http-client.types';
import type { HttpRetry, HttpRetryOptions } from '../interfaces/http-retry-options.interface';
import type { ResolvedHttpRetry } from '../interfaces/resolved-http-retry.interface';

/**
 * Retry options, checked: undefined for one attempt. The attempts and the backoff (exponential
 * with jitter) are resolved as `bunavel/resilience` resolves its own, so both read the same.
 */
export function resolveRetryOptions(
  input: HttpRetry | undefined,
  what: string,
): ResolvedHttpRetry | undefined {
  if (input === undefined || input === false) return undefined;

  const options: HttpRetryOptions =
    input === true ? {} : typeof input === 'number' ? { attempts: input } : input;

  if (typeof options !== 'object' || options === null)
    throw new TypeError(`${what} must be a boolean, a number of attempts or an options object`);

  const { attempts, delay } = resolveRetry(
    { attempts: options.attempts ?? DEFAULT_ATTEMPTS, backoff: options.backoff },
    {},
    what,
  );

  if (attempts === 1) return undefined;

  if (options.retryIf !== undefined && typeof options.retryIf !== 'function')
    throw new TypeError(`${what}.retryIf must be a function`);

  return {
    attempts,
    delay,
    methods: new Set<HttpMethod>(
      (options.methods ?? IDEMPOTENT_METHODS).map((m) => m.toUpperCase() as HttpMethod),
    ),
    statuses: new Set(options.statuses ?? RETRY_STATUSES),
    retryIf: options.retryIf,
    maxRetryAfterMs: toTimerMs(
      options.maxRetryAfter ?? DEFAULT_MAX_RETRY_AFTER,
      `${what}.maxRetryAfter`,
    ),
  };
}
