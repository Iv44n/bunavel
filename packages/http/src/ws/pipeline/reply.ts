import type { WsContext } from '../context/ws-context';
import { endFrame, exceptionFrame, frame } from '../wire';
import { INTERNAL_MESSAGE } from './error-handler';
import type { WsErrorPayload } from '../wire';
import type { WsErrorHandler, WsOutcome } from './pipeline.types';

/** A streamed item Bun dropped even after the queue drained: the stream ends with this. */
export const DROPPED_MESSAGE =
  'A streamed item was dropped: the client is over its backpressure limit';

const isAsyncIterable = (value: unknown): value is AsyncIterable<unknown> =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function';

/**
 * Sends what one message produced, back to its sender with its id. Built once per handler,
 * around the handler's error handler.
 */
export function createReplier(
  handleError: WsErrorHandler,
  report: (e: unknown, ctx: WsContext) => void,
) {
  /**
   * A value: nothing for `undefined` without an id (the client asked for no ack), an async
   * iterable as a stream, anything else as one reply. A late value, after the connection
   * closed, is dropped. `fromFilter`: what a filter returned, so a value that can't be sent
   * doesn't go back to the filters. Returns the stream's or the filters' work, if any is
   * still going.
   */
  const reply = (ctx: WsContext, value: unknown, fromFilter = false): Promise<void> | undefined => {
    if (ctx.client._closed) return;

    if (value === undefined && ctx.id === undefined) return;

    if (isAsyncIterable(value)) return stream(ctx, value);

    let text: string;

    try {
      text = frame(ctx.event, value, ctx.id);
    } catch (error) {
      // A value JSON can't encode (a BigInt, a cycle).
      if (fromFilter) {
        report(error, ctx);
        sendException(ctx, { status: 'error', message: INTERNAL_MESSAGE });

        return;
      }

      return settle(ctx, handleError(error, ctx));
    }

    ctx.client.socket.send(text);

    return undefined;
  };

  /**
   * An `exception` with the message's id. A payload JSON can't encode (a BigInt, a cycle in a
   * WsException's fields) is reported and sent as `Internal server error` instead, so the
   * client still gets its answer.
   */
  const sendException = (ctx: WsContext, payload: WsErrorPayload): void => {
    if (ctx.client._closed) return;

    let text: string;

    try {
      text = exceptionFrame(payload, ctx.id);
    } catch (error) {
      report(error, ctx);
      text = exceptionFrame({ status: 'error', message: INTERNAL_MESSAGE }, ctx.id);
    }

    ctx.client.socket.send(text);
  };

  const settle = (
    ctx: WsContext,
    outcome: WsOutcome | Promise<WsOutcome>,
  ): Promise<void> | undefined => {
    if (outcome instanceof Promise) return outcome.then((o) => settle(ctx, o));

    if (outcome.ok) return reply(ctx, outcome.value, true);

    if (outcome.payload) sendException(ctx, outcome.payload);

    return undefined;
  };

  /**
   * How a stream that failed ends, so the client's stream always ends: a filter's value is
   * its last item, then the end marker; an error no filter answered is an `exception`.
   */
  const endStream = async (ctx: WsContext, error: unknown): Promise<void> => {
    const outcome = await handleError(error, ctx);

    if (ctx.client._closed) return;

    if (!outcome.ok) {
      if (outcome.payload) sendException(ctx, outcome.payload);

      return;
    }

    let text: string | undefined;

    try {
      text = outcome.value === undefined ? undefined : frame(ctx.event, outcome.value, ctx.id);
    } catch (e) {
      report(e, ctx);
      sendException(ctx, { status: 'error', message: INTERNAL_MESSAGE });

      return;
    }

    if (text !== undefined) ctx.client.socket.send(text);

    ctx.client.socket.send(endFrame(ctx.event, ctx.id));
  };

  /**
   * Each item as a reply, then `{ event, id?, done: true }`. A backpressured client (a send
   * queued) is waited for before the next item; a closed connection stops the stream (its
   * iterator's return() runs). An item Bun drops (over `backpressureLimit`) is sent again once
   * the queue drains; dropped again, the stream ends with an `exception` carrying the id. An
   * error ends it with an `exception` carrying the id.
   */
  const stream = async (ctx: WsContext, source: AsyncIterable<unknown>): Promise<void> => {
    const client = ctx.client;
    const it = source[Symbol.asyncIterator]();
    let done = false;
    let dropped = false;

    try {
      for (;;) {
        const step = await it.next();

        if (step.done) {
          done = true;
          break;
        }

        if (client._closed) break;

        const text = frame(ctx.event, step.value, ctx.id);
        let status = client.socket.send(text);

        // Dropped (over backpressureLimit, other sends filled the queue): wait for the queue
        // to empty and send it again, rather than lose an item silently.
        if (status === 0 && !client._closed && client.bufferedAmount > 0) {
          await client.drained();

          if (client._closed) break;

          status = client.socket.send(text);
        }

        if (status === 0) {
          sendException(ctx, { status: 'error', message: DROPPED_MESSAGE });
          dropped = true;
          break;
        }

        if (status === -1) await client.drained();

        if (client._closed) break;
      }
    } catch (error) {
      await endStream(ctx, error);

      return;
    } finally {
      if (!done) {
        try {
          await it.return?.();
        } catch (error) {
          report(error, ctx);
        }
      }
    }

    if (!client._closed && !dropped) client.socket.send(endFrame(ctx.event, ctx.id));
  };

  return { reply, settle };
}
