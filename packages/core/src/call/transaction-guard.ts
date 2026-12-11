import type { CallScope } from '../interfaces/call-scope.interface';

/**
 * @internal A transaction's work, for the call (request, message) that started it: it doesn't
 * start once the call was aborted, and its result is thrown away (so the transaction rolls
 * back) when the call was aborted by the time it would commit.
 */
export async function guardTransaction<R>(
  call: CallScope | undefined,
  fn: () => R | Promise<R>,
): Promise<R> {
  call?.throwIfAborted();
  const result = await fn();

  call?.throwIfAborted();

  return result;
}
