import { RequestScope } from '@bunavel/core';
import { heldWorkCap, runInCall, waitHeld } from '@bunavel/core/internal';
import { RpcContext } from '../context/rpc.context';
import type { Abandon } from './server-logger';
import type { CompiledHandler, Outcome } from '../pipeline/pipeline.types';
import { isAsyncIterable } from '../utils/is-async-iterable';
import { isSubscribable } from '../utils/observable';
import type { StreamFlow } from './stream-flows';

/** The RpcContext one handler runs with (and its RequestScope, if the handler needs one). */
export function handlerContext(
  handler: CompiledHandler,
  route: string,
  data: unknown,
  context: (pattern: string) => object,
  id: string | number | undefined,
  signal: AbortSignal | undefined,
  /** The packet's `headers` field, if any (see RpcContext.header()). */
  headers: unknown,
): RpcContext {
  const ctx = new RpcContext(route, data, context(route), handler.info, id, signal);

  if (headers !== undefined) ctx._headers = headers;

  if (handler.scoped) ctx._scope = new RequestScope(ctx);

  return ctx;
}

/** Runs the handler as the current call: services it reaches see its signal. */
export function runHandler(
  handler: CompiledHandler,
  ctx: RpcContext,
): ReturnType<CompiledHandler['run']> {
  return runInCall(ctx, (c) => handler.run(c));
}

/**
 * A handler ended: end its scope, then settle (an ack, a nack) and only then drop it from
 * the in-flight count (`done`), so a drain waits for the settle. Work an abort left running
 * (an interceptor's next(), a @Timeout on the handler) doesn't hold the settle: the message
 * is settled now, and only its scope end and in-flight release wait for that work, at most
 * heldWorkCap(abandon.timeout) ms, after which they go ahead with a warning naming the handler.
 */
export function finishRun(
  ctx: RpcContext,
  done: () => void,
  settled: (() => void) | undefined,
  abandon: Abandon,
): void {
  const held = waitHeld(ctx._call, abandon.timeout);

  if (!held) return endRun(ctx, done, settled);

  try {
    settled?.();
  } finally {
    void held.then((timedOut) => {
      if (timedOut)
        abandon.warn(
          `${ctx.route.method} ${ctx.pattern}: work an abort left running is still going after ` +
            `${heldWorkCap(abandon.timeout)}ms; ending its scope and releasing it from the in-flight count`,
        );

      endRun(ctx, done);
    });
  }
}

function endRun(ctx: RpcContext, done: () => void, settled?: () => void): void {
  const ended = ctx._scope?.end();
  const finished = settled
    ? () => {
        try {
          settled();
        } finally {
          done();
        }
      }
    : done;

  if (ended) void ended.then(finished);
  else finished();
}

/**
 * Ties a streamed reply's flow to its call: a call already cancelled stops it, and a stopped
 * stream (a cancel, a closed connection, shutdown) aborts the call, so a generator watching
 * ctx.signal stops too.
 */
export function linkFlow(
  flow: StreamFlow,
  ctx: RpcContext,
  signal: AbortSignal | undefined,
): StreamFlow {
  if (signal?.aborted) flow.stop('gone');

  void flow
    .stopped()
    .then((end) =>
      ctx
        ._callAbort()
        .abort(new DOMException(`The streamed reply was stopped (${end})`, 'AbortError')),
    );

  return flow;
}

/** A value replied as a stream (an async iterable, an Observable). */
export const isStream = (outcome: Outcome): boolean =>
  outcome.ok && (isAsyncIterable(outcome.value) || isSubscribable(outcome.value));
