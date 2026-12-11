import type { CallScope } from '../interfaces/call-scope.interface';
import { runInCall } from './call-scope';

/**
 * @internal `source`, with each step (next, return, throw) run as `call`: a generator body
 * pulled from outside the call (a transport's stream pump) still sees currentCall() and
 * callSignal().
 */
export function iterateInCall<T>(
  call: CallScope,
  source: AsyncIterable<T>,
): AsyncIterableIterator<T> {
  const it = source[Symbol.asyncIterator]();

  return {
    next: (value?: unknown) => runInCall(call, () => it.next(value)),
    return: (value?: unknown) =>
      runInCall(call, async () => (await it.return?.(value)) ?? { done: true, value: value as T }),
    throw: (error?: unknown) =>
      runInCall(call, async () => {
        if (it.throw) return it.throw(error);

        throw error;
      }),
    [Symbol.asyncIterator]() {
      return this;
    },
  };
}
