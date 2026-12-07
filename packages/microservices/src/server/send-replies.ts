import type { RpcContext } from '../context/rpc.context';
import type { ReplyFn } from '../interfaces/transport.interface';
import type { ErrorHandler, Outcome } from '../pipeline/pipeline.types';
import { isAsyncIterable } from '../utils/is-async-iterable';

/**
 * Writes a request's replies in Nest's packet shapes: one `{ response, isDisposed: true, id }`
 * for a value, `{ err, isDisposed: true, id }` for an error, and for an async iterable one
 * `{ response, id }` per item then `{ isDisposed: true, id }`. An error midway goes through
 * the handler's filters and ends the stream. Resolves once the last packet is written.
 */
export async function sendReplies(
  outcome: Outcome,
  id: string | number,
  reply: ReplyFn,
  handleError: ErrorHandler,
  ctx: RpcContext,
): Promise<void> {
  if (!outcome.ok) return void (await reply({ err: outcome.err, isDisposed: true, id }));
  const value = outcome.value;
  if (!isAsyncIterable(value)) {
    return void (await reply({ response: value, isDisposed: true, id }));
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
  if (failure === undefined) return void (await reply({ isDisposed: true, id }));
  await reply(
    failure.ok
      ? { response: failure.value, isDisposed: true, id }
      : { err: failure.err, isDisposed: true, id },
  );
}

/** Drains an event handler's async iterable (nobody reads it), reporting a failure. */
export async function drainEvent(
  outcome: Outcome,
  handleError: ErrorHandler,
  ctx: RpcContext,
): Promise<void> {
  if (!outcome.ok || !isAsyncIterable(outcome.value)) return;
  try {
    for await (const _ of outcome.value);
  } catch (error) {
    await handleError(error, ctx);
  }
}
