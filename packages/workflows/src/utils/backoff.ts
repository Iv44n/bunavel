import type { WorkflowBackoffOptions } from '../interfaces/step-options.interface';
import type { Duration } from '../workflows.types';
import { toMs } from './to-ms';

/** A resolved backoff: the delay in ms after failed attempt `attempt` (1 for the first). */
export type BackoffFn = (attempt: number, error: unknown) => number;

/**
 * `delay * factor^(attempt-1)`, capped at `maxDelay`, with jitter so retries of steps that
 * failed together spread out. A function is called as is (its Duration converted).
 */
export function backoffOf(
  option: WorkflowBackoffOptions | ((attempt: number, error: unknown) => Duration) | undefined,
  what: string,
  defaults: { delay: number; factor: number; maxDelay: number; jitter: 'equal' | 'full' | 'none' },
): BackoffFn {
  if (typeof option === 'function')
    return (attempt, error) => toMs(option(attempt, error), `${what}()`, true);

  const o = option ?? {};
  const delay = o.delay === undefined ? defaults.delay : toMs(o.delay, `${what}.delay`, true);
  const maxDelay =
    o.maxDelay === undefined ? defaults.maxDelay : toMs(o.maxDelay, `${what}.maxDelay`, true);
  const factor = o.factor ?? defaults.factor;

  if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 1)
    throw new RangeError(`${what}.factor must be >= 1, got ${String(factor)}`);

  const jitter = o.jitter ?? defaults.jitter;

  if (jitter !== 'equal' && jitter !== 'full' && jitter !== 'none')
    throw new TypeError(`${what}.jitter must be 'equal', 'full' or 'none'`);

  return (attempt) => {
    const base = Math.min(maxDelay, delay * factor ** Math.max(0, attempt - 1));

    if (jitter === 'none') return base;

    if (jitter === 'full') return Math.random() * base;

    return base / 2 + (Math.random() * base) / 2;
  };
}
