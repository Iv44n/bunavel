import { toTimerMs } from '@bunavel/resilience/internal';
import type { Duration } from '../http-client.types';

const DEFAULT_TIMEOUT = '30s';

/** A timeout option in ms (default 30s): undefined for none (`false`). */
export function resolveTimeout(
  value: Duration | false | undefined,
  what: string,
): number | undefined {
  if (value === false) return undefined;

  return toTimerMs(value ?? DEFAULT_TIMEOUT, what);
}
