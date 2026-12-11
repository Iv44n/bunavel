import { runInCall } from '@bunavel/core/internal';
import type { RpcContext } from '../context/rpc.context';
import type { ReplyFn } from '../interfaces/transport.interface';
import { SHUTTING_DOWN_MESSAGE } from '../microservices.constants';
import type { ErrorHandler, Outcome } from '../pipeline/pipeline.types';
import { isAsyncIterable } from '../utils/is-async-iterable';
import { fromSubscribable, isSubscribable } from '../utils/observable';
import type { StreamEnd, StreamFlow } from './stream-flows';

/** A handler's value as the stream of its replies: an async iterable, or an Observable's emissions. */
function streamOf(
  value: unknown,
  warn?: (message: string) => void,
): AsyncIterable<unknown> | undefined {
  if (isAsyncIterable(value)) return value;

  if (isSubscribable(value)) return fromSubscribable(value, warn);

  return undefined;
}

/** What a client whose stream the server stopped is told (nothing if it is gone or asked). */
function endPacket(end: StreamEnd, id: string | number) {
  if (end === 'closing')
    return { err: { status: 'error', message: SHUTTING_DOWN_MESSAGE }, isDisposed: true, id };

  if (end === 'timeout')
    return {
      err: { status: 'error', message: 'The stream was stopped: its client took no more of it' },
      isDisposed: true,
      id,
    };

  return undefined;
}

/**
 * Writes a request's replies as packets: one `{ response, isDisposed: true, id }` for a value,
 * `{ err, isDisposed: true, id }` for an error, and for an async iterable (or anything with
 * `subscribe()`, an Observable) one `{ response, id }` per item then `{ isDisposed: true, id }`.
 * An error midway goes through the handler's filters and ends the stream. Resolves once the
 * last packet is written: true if the request ended with an internal error (Outcome's
 * `internal`). `onFailure` gets the failed outcome a request ended with, if any.
 *
 * With `openFlow`, the stream can be stopped (a cancel, its connection closing, shutdown): the
 * source is stopped (`return()`), even while waiting for its next item, and the client is
 * told why where it still listens. An async generator stuck on an `await` only runs its
 * `finally` once that settles. If the client paces the stream (credit), an item is pulled
 * from the source only once it has credit for it, and the first item says so (`flow`).
 */
export async function sendReplies(
  outcome: Outcome,
  id: string | number,
  reply: ReplyFn,
  handleError: ErrorHandler,
  ctx: RpcContext,
  onFailure?: (failure: Outcome) => void,
  /** Registers the stream, so it can be stopped (and paced): only a stream needs one. */
  openFlow?: () => StreamFlow,
  warn?: (message: string) => void,
): Promise<boolean> {
  if (!outcome.ok) {
    onFailure?.(outcome);
    await reply({ err: outcome.err, isDisposed: true, id });

    return outcome.internal === true;
  }

  const value = outcome.value;

  if (!isAsyncIterable(value) && !isSubscribable(value)) {
    await reply({ response: value, isDisposed: true, id });

    return false;
  }

  // Its items are pulled in the call (a generator's body sees currentCall(), callSignal()).
  return runInCall(ctx, () =>
    streamReplies(streamOf(value, warn)!, id, reply, handleError, ctx, onFailure, openFlow),
  );
}

async function streamReplies(
  stream: AsyncIterable<unknown>,
  id: string | number,
  reply: ReplyFn,
  handleError: ErrorHandler,
  ctx: RpcContext,
  onFailure: ((failure: Outcome) => void) | undefined,
  openFlow: (() => StreamFlow) | undefined,
): Promise<boolean> {
  let failure: Outcome | undefined;
  const flow = openFlow?.();
  const it = stream[Symbol.asyncIterator]();
  // Stopped while waiting for its next item, the source is told at once: an Observable
  // unsubscribes and its pending next() ends. An async generator stuck on an `await` takes
  // the return() once that settles (then its finally runs).
  let ended = false;

  void flow?.stopped().then(() => {
    if (!ended) void it.return?.()?.catch(() => {});
  });

  const stop = async (): Promise<false> => {
    ended = true;
    await it.return?.();
    const last = flow?.ended && endPacket(flow.ended, id);

    if (last) await reply(last);

    return false;
  };

  for (let first = true; ; first = false) {
    if (flow) {
      const go = flow.take();

      if (!(go === true || (go !== false && (await go)))) return stop();
    }

    let step: IteratorResult<unknown>;

    try {
      step = await it.next();
    } catch (error) {
      if (flow?.ended) return stop();

      failure = await handleError(error, ctx);
      break;
    }

    if (flow?.ended) return stop();

    if (step.done) break;

    try {
      await reply(
        flow?.credit !== undefined && first
          ? { response: step.value, id, flow: flow.address ?? true }
          : { response: step.value, id },
      );
    } catch (error) {
      // The reply can't be written (the connection is gone): stop the source.
      ended = true;
      await it.return?.();
      throw error;
    }
  }

  ended = true;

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
 * Drains an event handler's async iterable or Observable (nobody reads it), reporting a
 * failure. Resolves true if the handler ended with an internal error. `onFailure` gets the
 * failed outcome.
 */
export async function drainEvent(
  outcome: Outcome,
  handleError: ErrorHandler,
  ctx: RpcContext,
  onFailure?: (failure: Outcome) => void,
  warn?: (message: string) => void,
): Promise<boolean> {
  if (!outcome.ok) {
    onFailure?.(outcome);

    return outcome.internal === true;
  }

  const value = outcome.value;

  if (!isAsyncIterable(value) && !isSubscribable(value)) return false;

  // Drained in the call, as a request's stream is (see sendReplies).
  return runInCall(ctx, () => drain(streamOf(value, warn)!, handleError, ctx, onFailure));
}

async function drain(
  stream: AsyncIterable<unknown>,
  handleError: ErrorHandler,
  ctx: RpcContext,
  onFailure: ((failure: Outcome) => void) | undefined,
): Promise<boolean> {
  try {
    for await (const _ of stream);
  } catch (error) {
    const failure = await handleError(error, ctx);

    if (!failure.ok) onFailure?.(failure);

    return !failure.ok && failure.internal === true;
  }

  return false;
}
