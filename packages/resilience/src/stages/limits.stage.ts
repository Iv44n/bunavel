import type { Hooks } from '../interfaces/hooks.interface';
import type { Stages } from '../interfaces/stages.interface';
import type { Fn, Out } from '../resilience.types';
import { timed } from './timeout.stage';

export function limited<T>(
  s: Stages,
  hooks: Hooks,
  fn: Fn<T>,
  attempt: number,
  parent: AbortSignal | undefined,
  source: string | undefined,
): Out<T> {
  if (!s.rateLimiter && !s.bulkhead) return timed(s, hooks, fn, attempt, parent, source);

  return limitedAsync(s, hooks, fn, attempt, parent, source);
}

async function limitedAsync<T>(
  s: Stages,
  hooks: Hooks,
  fn: Fn<T>,
  attempt: number,
  parent: AbortSignal | undefined,
  source: string | undefined,
): Promise<T> {
  const bulkhead = s.bulkhead;
  const limiter = s.rateLimiter;

  if (limiter) {
    // A bulkhead that would refuse the call right away does so before a token is spent.
    if (bulkhead?.isFull()) bulkhead.acquire(parent, source);

    const wait = limiter.acquire(parent, source);

    if (wait) await wait;
  }

  if (!bulkhead) return timed(s, hooks, fn, attempt, parent, source);

  let wait: Promise<void> | undefined;

  try {
    wait = bulkhead.acquire(parent, source);

    if (wait) await wait;
  } catch (error) {
    // Refused (it filled up while this call waited for its token, or the wait timed out or was
    // aborted): the call never went out, so its token goes back.
    limiter?.refund();
    throw error;
  }

  try {
    return await timed(s, hooks, fn, attempt, parent, source);
  } finally {
    bulkhead.release();
  }
}
