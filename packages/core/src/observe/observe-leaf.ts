import type { CallEnd, CallOp, CallStart } from '../interfaces/observed-call.interface';
import { isThenable } from '../utils/is-thenable';
import type { Instrumentation } from './instrumentation';

/**
 * Runs `fn`, a call that starts no calls of its own (a Redis command, a database query), as
 * an observed `op` call when some observer would act on it (see Instrumentation.accepts()):
 * a child of the current call, ended when `fn` returns or settles. Unlike observe() it opens
 * no AsyncLocalStorage frame. Otherwise it is `fn()` after that check, and `start` is never
 * called.
 */
export function observeLeaf<R>(
  instrumentation: Instrumentation | undefined,
  op: CallOp,
  start: () => CallStart,
  fn: () => R,
  /** Attributes known once it failed (a database's own error code). */
  endOfError?: (error: unknown) => CallEnd,
): R {
  if (!instrumentation?.accepts(op)) return fn();

  const call = instrumentation.begin(start());

  if (!call) return fn();

  const failed = (error: unknown): CallEnd => endOfError?.(error) ?? { error };
  let out: R;

  try {
    out = fn();
  } catch (error) {
    call.end(failed(error));
    throw error;
  }

  if (!isThenable(out)) {
    call.end();

    return out;
  }

  return Promise.resolve(out).then(
    (value) => {
      call.end();

      return value;
    },
    (error: unknown) => {
      call.end(failed(error));
      throw error;
    },
  ) as R;
}
