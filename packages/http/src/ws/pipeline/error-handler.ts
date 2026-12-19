import { createFilterSelector, isThenable } from '@bunavel/core/internal';
import { HttpException } from '../../http/exceptions/http.exception';
import { ValidationException } from '../../http/exceptions/validation.exception';
import type { WsContext } from '../context/ws-context';
import { WsException } from '../exceptions/ws.exception';
import type { WsErrorPayload } from '../wire';
import type { WsErrorHandler, WsExceptionFilter, WsOutcome } from './pipeline.types';

export const ABORTED_MESSAGE = 'The call was aborted';
export const INTERNAL_MESSAGE = 'Internal server error';

/**
 * The error is the reason the message was aborted with: its connection closing, or a
 * signal's own abort (`AbortSignal.timeout()` through next({ signal })). An error of the
 * app's own that aborted it (a resilience TimeoutError) is handled as any error.
 */
function isOwnAbort(error: unknown, ctx: WsContext): boolean {
  if (ctx.client._closed && error === ctx.client._closeReason) return true;

  // The message's, or one interceptor's next({ signal }) attempt's.
  return error instanceof DOMException && ctx._call?.isAbortReason(error) === true;
}

/**
 * A filter answered a gateway message with an HTTP Response (one written for routes, applied
 * at class level): there is no response to send on a socket. Reported, and answered
 * `Internal server error`.
 */
function responseFromFilter(filter: object): Error {
  return new TypeError(
    `${filter.constructor.name}.catch() returned a Response to a WebSocket message. Return the ` +
      'value to send as the reply, call ctx.client.send() and return nothing, or move the filter ' +
      "to the gateway's routes only.",
  );
}

/** The `exception` payload for an error no filter handled; undefined reports it. */
export function knownPayload(error: unknown): WsErrorPayload | undefined {
  if (error instanceof WsException) {
    const e = error.error;

    return typeof e === 'string' ? { status: 'error', message: e } : { ...e, status: 'error' };
  }

  if (error instanceof ValidationException)
    return { status: 'error', message: 'Validation failed', issues: error.issues };

  if (error instanceof HttpException) return httpPayload(error);

  return undefined;
}

/**
 * An HttpException (an auth guard's 401 or 403, a service shared with HTTP routes): its body,
 * with `status: 'error'` and its `statusCode`, as a microservice replies it, so a client tells
 * a 401 from a 403 as an HTTP client would. The body's `message` is kept as it is (an array
 * included); a body without one gets the exception's message.
 */
function httpPayload(error: HttpException): WsErrorPayload {
  const body = typeof error.body === 'string' ? { message: error.body } : error.body;

  // The body first: it can't replace `status` or `statusCode`.
  return {
    message: error.message,
    ...body,
    status: 'error',
    statusCode: error.status,
  } as WsErrorPayload;
}

/**
 * Errors from guards, interceptors and the handler go to the first matching filter (selected
 * as on HTTP routes, cached per error type). What a filter returns is sent as the message's
 * reply; what it throws is sent as an `exception`. No filter: a WsException, HttpException or
 * validation error becomes an `exception` with its message; anything else is reported and
 * answered `Internal server error`.
 */
export function createWsErrorHandler(
  filters: WsExceptionFilter[],
  report: (error: unknown, ctx: WsContext) => void,
): WsErrorHandler {
  const select = createFilterSelector(filters);

  const serialize = (error: unknown, ctx: WsContext): WsOutcome => {
    try {
      const known = knownPayload(error);

      if (known) return { ok: false, payload: known };

      // Expected, not a bug: nothing to answer on a closed connection.
      if (isOwnAbort(error, ctx)) {
        return {
          ok: false,
          payload: ctx.client._closed ? undefined : { status: 'error', message: ABORTED_MESSAGE },
        };
      }
    } catch {
      // An error even inspecting throws on (a Proxy): reported below.
    }

    report(error, ctx);

    return { ok: false, payload: { status: 'error', message: INTERNAL_MESSAGE } };
  };

  if (filters.length === 0) return serialize;

  return (error, ctx) => {
    let entry: ReturnType<typeof select>;

    try {
      entry = select(error);
    } catch {
      return serialize(error, ctx);
    }

    if (!entry) return serialize(error, ctx);

    const accept = (value: unknown): WsOutcome =>
      value instanceof Response
        ? serialize(responseFromFilter(entry.filter), ctx)
        : { ok: true, value };

    try {
      const out = (entry.filter as { catch(e: unknown, c: WsContext): unknown }).catch(error, ctx);

      // Any thenable a filter returns is awaited, not sent as the reply.
      if (isThenable(out))
        return Promise.resolve(out).then(accept, (e: unknown) => serialize(e, ctx));

      return accept(out);
    } catch (e) {
      return serialize(e, ctx);
    }
  };
}
