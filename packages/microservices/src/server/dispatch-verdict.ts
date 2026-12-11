import type { DispatchResult, SettleFn } from '../interfaces/transport.interface';
import type { Outcome } from '../pipeline/pipeline.types';

export const NOT_HANDLED: DispatchResult = {
  handled: false,
  internalError: false,
  rejected: false,
  failed: false,
};

/** How one handler ended, for settle(). */
export interface Verdict {
  internalError: boolean;
  rejected: boolean;
  failed: boolean;
  error?: unknown;
}

/** Read from the outcome itself, so a reply that fails to write doesn't hide it. */
export const verdictOf = (outcome: Outcome): Verdict => ({
  internalError: !outcome.ok && outcome.internal === true,
  rejected: outcome.rejected === true,
  failed: !outcome.ok,
  error: outcome.ok ? undefined : outcome.error,
});

/** Records a failure that came after the outcome (a stream that threw midway). */
export const failedLater = (verdict: Verdict) => (failure: Outcome) => {
  if (failure.ok || verdict.failed) return;

  verdict.failed = true;
  verdict.error = failure.error;
};

/**
 * Calls `settle` once `count` handlers have finished: an internal error if any failed so,
 * rejected if every one refused the message before running, failed (with the first error)
 * if any ended with an error no filter answered.
 */
export function settleAfter(count: number, settle: SettleFn): (verdict: Verdict) => void {
  let left = count;
  let internal = false;
  let rejected = true;
  let failed = false;
  let error: unknown;

  return (verdict) => {
    internal ||= verdict.internalError;
    rejected &&= verdict.rejected;

    if (verdict.failed && !failed) {
      failed = true;
      error = verdict.error;
    }

    if (--left === 0)
      settle({
        handled: true,
        internalError: internal,
        rejected,
        failed,
        ...(failed ? { error } : {}),
      });
  };
}
