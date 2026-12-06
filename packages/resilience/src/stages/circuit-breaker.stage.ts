import type { BreakerImpl } from '../circuit-breaker';
import type { Hooks } from '../interfaces/hooks.interface';
import type { Stages } from '../interfaces/stages.interface';
import type { BreakerOutcome, Fn, Out } from '../resilience.types';
import { isClientError } from '../utils/is-client-error';
import { isPromise } from '../utils/is-promise';
import { isRejection } from '../utils/is-rejection';
import { limited } from './limits.stage';

function outcomeOf(
  error: unknown,
  recordIf: Stages['recordIf'],
  parent: AbortSignal | undefined,
): BreakerOutcome {
  if (parent?.aborted || isRejection(error)) return 'ignored';
  if (recordIf) {
    // A throwing recordIf counts the call as failed: the outcome must still be recorded, or a
    // half-open breaker would wait for this probe forever.
    try {
      return recordIf(error) ? 'failure' : 'ignored';
    } catch {
      return 'failure';
    }
  }
  return isClientError(error) ? 'ignored' : 'failure';
}

/** One attempt. Stages it doesn't use add no async frame (callers await the result). */
export function attemptOnce<T>(
  s: Stages,
  hooks: Hooks,
  fn: Fn<T>,
  attempt: number,
  parent: AbortSignal | undefined,
  source: string | undefined,
): Out<T> {
  if (parent?.aborted) throw parent.reason;
  if (!s.breaker) return limited(s, hooks, fn, attempt, parent, source);
  return guarded(s, s.breaker, hooks, fn, attempt, parent, source);
}

async function guarded<T>(
  s: Stages,
  breaker: BreakerImpl,
  hooks: Hooks,
  fn: Fn<T>,
  attempt: number,
  parent: AbortSignal | undefined,
  source: string | undefined,
): Promise<T> {
  const admitted = breaker.admit(source);
  const admission = isPromise(admitted) ? await admitted : admitted;
  let result: T;
  try {
    result = await limited(s, hooks, fn, attempt, parent, source);
  } catch (error) {
    const r = breaker.record(admission, outcomeOf(error, s.recordIf, parent), source);
    if (r) await r;
    throw error;
  }
  const r = breaker.record(admission, 'success', source);
  if (r) await r;
  return result;
}
