import type { ResilienceDecorator } from '../interfaces/resilience-decorator.interface';
import type { RetryOptions } from '../interfaces/retry-options.interface';
import { resolveRetry } from '../utils/resolve-retry';
import { decorator } from './resilience.wrapper';

/**
 * Retry failed calls (Nest's `@Retry()`): `attempts` in all (default 3), with exponential
 * backoff and jitter. On HTTP routes only GET, HEAD and OPTIONS are retried unless
 * `idempotent: true`. `@Retry(false)` turns off a retry from the class or a preset.
 */
export function Retry(options: RetryOptions | false = {}): ResilienceDecorator {
  if (options !== false) resolveRetry(options, {}, '@Retry');
  return decorator('retry', options);
}
