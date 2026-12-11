import { createFilterSelector } from '@bunavel/core/internal';
import type { RpcContext } from '../context/rpc.context';
import { RpcException } from '../exceptions/rpc.exception';
import { ABORTED_MESSAGE, UNKNOWN_EXCEPTION_MESSAGE } from '../microservices.constants';
import { isThenable } from '../utils/is-async-iterable';
import type { ErrorHandler, Outcome, RpcExceptionFilter } from './pipeline.types';
import { serializeError } from './serialize-error';

/**
 * The error is the reason the call was aborted with (see RpcContext.signal): the transport's
 * cancel, a stopped stream, or a signal's own abort (`AbortSignal.timeout()`). An error of
 * the app's own that aborted it (a resilience TimeoutError) is handled as any error.
 */
function isOwnAbort(error: unknown, ctx: RpcContext): boolean {
  const base = ctx._baseSignal;

  if (base?.aborted && error === base.reason) return true;

  // The call's, or one interceptor's next({ signal }) attempt's.
  return error instanceof DOMException && ctx._call?.isAbortReason(error) === true;
}

const describeAbort = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

/**
 * Errors from guards, interceptors and the handler go to the first matching filter
 * (selected as on HTTP routes, cached per error type). What a filter returns is sent as the
 * reply; what it throws is sent as the error. No filter: the error is serialized (an
 * RpcException's error as it is, anything else as Internal server error).
 * For events nothing is sent: an error no filter handled is reported to `onUnhandled`.
 */
export function createErrorHandler(
  filters: RpcExceptionFilter[],
  onUnhandled: (error: unknown, ctx: RpcContext) => void,
  kind: 'message' | 'event',
  warn: (message: string) => void = () => {},
): ErrorHandler {
  const select = createFilterSelector(filters);

  // onUnhandled is the app's (a logger): if it throws, the client still gets its reply and
  // the handler still leaves the in-flight count; both errors go to the console instead.
  const report = (error: unknown, ctx: RpcContext): void => {
    try {
      onUnhandled(error, ctx);
    } catch (reportError) {
      console.error(
        `[bunavel:microservices] onUnhandledError threw while reporting an error of ${ctx.pattern}:`,
        reportError,
        '\nThe error it was reporting:',
        error,
      );
    }
  };

  const serialize = (error: unknown, ctx: RpcContext): Outcome => {
    // The call's own abort, thrown at a checkpoint: expected, so not reported as a bug. A
    // handler stopped midway is an internal error all the same: it never settled its
    // message (an RMQ ack), so the transport's own settle (nackOnInternalError) must.
    if (!(error instanceof RpcException) && isOwnAbort(error, ctx)) {
      if (kind === 'event') {
        warn(`The ${ctx.pattern} event was aborted: ${describeAbort(error)}`);

        return { ok: false, err: undefined, internal: ctx._invoked === true, error };
      }

      const err = { status: 'error', message: ABORTED_MESSAGE };

      return { ok: false, err, internal: ctx._invoked === true, error };
    }

    if (kind === 'event') {
      report(error, ctx);

      return { ok: false, err: undefined, internal: !(error instanceof RpcException), error };
    }

    let internal = false;
    const err = serializeError(error, (e) => {
      internal = true;
      report(e, ctx);
    });

    return { ok: false, err, internal, error };
  };

  // An error that even inspecting throws on (a Proxy whose traps throw) is an internal error:
  // the caller still gets its reply and the handler still leaves the in-flight count.
  const fail = (error: unknown, ctx: RpcContext): Outcome => {
    try {
      return serialize(error, ctx);
    } catch (inspectError) {
      report(inspectError, ctx);

      return {
        ok: false,
        err: kind === 'event' ? undefined : { status: 'error', message: UNKNOWN_EXCEPTION_MESSAGE },
        internal: true,
        error,
      };
    }
  };

  return (error, ctx) => {
    let entry: ReturnType<typeof select>;

    try {
      entry = select(error);
    } catch {
      // A thrown object whose `constructor` getter throws: no filter can be chosen for it.
      return fail(error, ctx);
    }

    if (!entry) return fail(error, ctx);

    try {
      const out = (entry.filter as { catch(e: unknown, c: RpcContext): unknown }).catch(error, ctx);

      if (isThenable(out)) {
        return Promise.resolve(out).then(
          (value): Outcome => ({ ok: true, value }),
          (e: unknown) => fail(e, ctx),
        );
      }

      return { ok: true, value: out };
    } catch (e) {
      return fail(e, ctx);
    }
  };
}
