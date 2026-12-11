import type { OutboxBackoffOptions } from '../interfaces/outbox-module-options.interface';
import type { Duration } from '../outbox.types';
import { toMs } from './to-ms';

/**
 * The retry delay, in ms, after failed attempt `attempt` (1 for the first): `delay *
 * factor^(attempt-1)`, capped at `maxDelay`, with jitter so retries of a batch that failed
 * together spread out. A function is called as is (its Duration converted).
 */
export function backoffOf(
  option: OutboxBackoffOptions | ((attempt: number, error: unknown) => Duration) | undefined,
): (attempt: number, error: unknown) => number {
  if (typeof option === 'function')
    return (attempt, error) => toMs(option(attempt, error), 'retry.backoff()', true);

  const o = option ?? {};
  const delay = toMs(o.delay ?? '1s', 'OutboxModule retry.backoff.delay', true);
  const maxDelay = toMs(o.maxDelay ?? '5m', 'OutboxModule retry.backoff.maxDelay', true);
  const factor = o.factor ?? 2;

  if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 1)
    throw new RangeError(`OutboxModule: retry.backoff.factor must be >= 1, got ${String(factor)}`);

  const jitter = o.jitter ?? 'equal';

  if (jitter !== 'equal' && jitter !== 'full' && jitter !== 'none')
    throw new TypeError(`OutboxModule: retry.backoff.jitter must be 'equal', 'full' or 'none'`);

  return (attempt) => {
    const base = Math.min(maxDelay, delay * factor ** Math.max(0, attempt - 1));

    if (jitter === 'none') return base;

    if (jitter === 'full') return Math.random() * base;

    return base / 2 + (Math.random() * base) / 2;
  };
}
