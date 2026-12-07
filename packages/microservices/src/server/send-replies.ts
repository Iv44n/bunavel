import type { RpcContext } from '../context/rpc.context';
import type { ReplyFn } from '../interfaces/transport.interface';
import type { ErrorHandler, Outcome } from '../pipeline/pipeline.types';
import { isAsyncIterable } from '../utils/is-async-iterable';

/**
 * Writes a request's replies in Nest's packet shapes: one `{ response, isDisposed: true, id }`
 * for a value, `{ err, isDisposed: true, id }` for an error, and for an async iterable one
 * `{ response, id }` per item then `{ isDisposed: true, id }`. An error midway goes through
 * the handler's filters and ends the stream. Resolves once the last packet is written: true
 * if the request ended with an internal error (Outcome's `internal`). `onFailure` gets the
 * failed outcome a request ended with, if any.
 */
export async function sendReplies(
  outcome: Outcome,
  id: string | number,
  reply: ReplyFn,
  handleError: ErrorHandler,
  ctx: RpcContext,
  onFailure?: (failure: Outcome) => void,
): Promise<boolean> {
  if (!outcome.ok) {
    onFailure?.(outcome);
    await reply({ err: outcome.err, isDisposed: true, id });
    return outcome.internal === true;
  }
  const value = outcome.value;
  if (!isAsyncIterable(value)) {
    await reply({ response: value, isDisposed: true, id });
    return false;
  }
  let failure: Outcome | undefined;
  const it = value[Symbol.asyncIterator]();
  for (;;) {
    let step: IteratorResult<unknown>;
    try {
      step = await it.next();
    } catch (error) {
      failure = await handleError(error, ctx);
      break;
    }
    if (step.done) break;
    try {
      await reply({ response: step.value, id });
    } catch (error) {
      // The reply can't be written (the connection is gone): stop the source.
      await it.return?.();
      throw error;
    }
  }
  if (failure === undefined) {
    await reply({ isDisposed: true, id });
    return false;
  }
  if (!failure.ok) onFailure?.(failure);
  await reply(
    failure.ok
      ? { response: failure.value, isDisposed: true, id }
      : { err: failure.err, isDisposed: true, id },
  );
  return !failure.ok && failure.internal === true;
}

/**
 * Drains an event handler's async iterable (nobody reads it), reporting a failure. Resolves
 * true if the handler ended with an internal error. `onFailure` gets the failed outcome.
 */
export async function drainEvent(
  outcome: Outcome,
  handleError: ErrorHandler,
  ctx: RpcContext,
  onFailure?: (failure: Outcome) => void,
): Promise<boolean> {
  if (!outcome.ok) {
    onFailure?.(outcome);
    return outcome.internal === true;
  }
  if (!isAsyncIterable(outcome.value)) return false;
  try {
    for await (const _ of outcome.value);
  } catch (error) {
    const failure = await handleError(error, ctx);
    if (!failure.ok) onFailure?.(failure);
    return !failure.ok && failure.internal === true;
  }
  return false;
}
