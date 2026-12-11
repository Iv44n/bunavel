import type { ResilienceDefaults } from '../interfaces/policy-options.interface';
import type { ResolvedRetry } from '../interfaces/resolved-stages.interface';
import type { PolicyRetryOptions } from '../interfaces/retry-options.interface';
import { checkObject, fnOption, intOption } from './option-checks';
import { toTimerMs } from './to-timer-ms';

export function resolveRetry(
  input: PolicyRetryOptions,
  defaults: ResilienceDefaults['retry'] = {},
  what = 'retry',
): ResolvedRetry {
  checkObject(input, what);
  const attempts = intOption(input.attempts ?? defaults.attempts, 3, 1, `${what}.attempts`);
  const backoff = input.backoff ?? defaults.backoff ?? {};
  let delay: ResolvedRetry['delay'];

  if (typeof backoff === 'function') {
    delay = (attempt, error) => toTimerMs(backoff(attempt, error), `${what}.backoff()`);
  } else {
    checkObject(backoff, `${what}.backoff`);
    const d = defaults.backoff && typeof defaults.backoff === 'object' ? defaults.backoff : {};
    const base = toTimerMs(backoff.delay ?? d.delay ?? 200, `${what}.backoff.delay`);
    const factor = backoff.factor ?? d.factor ?? 2;

    if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 1)
      throw new RangeError(`${what}.backoff.factor must be a number >= 1, got ${String(factor)}`);

    const max = toTimerMs(backoff.maxDelay ?? d.maxDelay ?? 30_000, `${what}.backoff.maxDelay`);
    const jitter = backoff.jitter ?? d.jitter ?? (factor === 1 ? 'none' : 'full');

    if (jitter !== 'full' && jitter !== 'equal' && jitter !== 'none')
      throw new TypeError(`${what}.backoff.jitter must be 'full', 'equal' or 'none'`);

    delay = (attempt) => {
      const ms = Math.min(max, base * factor ** (attempt - 1));

      if (jitter === 'full') return Math.random() * ms;

      if (jitter === 'equal') return ms / 2 + Math.random() * (ms / 2);

      return ms;
    };
  }

  return {
    attempts,
    delay,
    retryIf: fnOption(input.retryIf ?? defaults.retryIf, `${what}.retryIf`),
    retryOnResult: fnOption(input.retryOnResult ?? defaults.retryOnResult, `${what}.retryOnResult`),
    idempotent: input.idempotent === true,
  };
}
