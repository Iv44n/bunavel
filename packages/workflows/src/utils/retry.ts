import type { ResolvedRetry } from '../interfaces/resolved-options.interface';
import type { WorkflowRetryOptions } from '../interfaces/step-options.interface';
import { backoffOf } from './backoff';
import { toCount } from './to-ms';

const BACKOFF_DEFAULTS = { delay: 1000, factor: 2, maxDelay: 300_000, jitter: 'equal' } as const;

/**
 * A retry option resolved over `fallback`: a number of attempts (keeping the fallback's
 * backoff), `false` for one attempt, or options (unset fields from the defaults).
 */
export function resolveRetry(
  input: WorkflowRetryOptions | number | false | undefined,
  fallback: ResolvedRetry | undefined,
  what: string,
): ResolvedRetry {
  const base: ResolvedRetry = fallback ?? {
    attempts: 3,
    backoff: backoffOf(undefined, `${what}.backoff`, BACKOFF_DEFAULTS),
    retryIf: undefined,
  };

  if (input === undefined) return base;

  if (input === false) return { ...base, attempts: 1 };

  if (typeof input === 'number') return { ...base, attempts: toCount(input, `${what}`, 1) };

  if (typeof input !== 'object' || input === null)
    throw new TypeError(`${what} must be options, a number of attempts or false`);

  if (input.retryIf !== undefined && typeof input.retryIf !== 'function')
    throw new TypeError(`${what}.retryIf must be a function`);

  return {
    attempts: toCount(input.attempts, `${what}.attempts`, base.attempts),
    backoff:
      input.backoff === undefined
        ? base.backoff
        : backoffOf(input.backoff, `${what}.backoff`, BACKOFF_DEFAULTS),
    retryIf: input.retryIf ?? base.retryIf,
  };
}
