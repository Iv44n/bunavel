import type { ResilienceDecorator } from '../interfaces/resilience-decorator.interface';
import type { Duration } from '../resilience.types';
import { resolveTimeout } from '../utils/resolve-timeout';
import { decorator } from './resilience.wrapper';

/**
 * Give each attempt at most `duration` (`'1.5s'`, `500`): its AbortSignal is aborted and the
 * call fails with TimeoutError (504 on HTTP). Without an argument: the preset's timeout, then
 * `defaults.timeout`, then 5 s. `@Timeout(false)` turns off an inherited one.
 */
export function Timeout(duration?: Duration | false): ResilienceDecorator {
  if (duration !== undefined && duration !== false) resolveTimeout(duration, '@Timeout');

  return decorator('timeout', duration ?? null);
}
