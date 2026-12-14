import { createFilterSelector, failObservedCall, isThenable } from '@bunavel/core/internal';
import type { Context } from '../context';
import type { ErrorMapper } from '../error-mapping/error-mapper.interface';
import { HttpException } from '../exceptions/http.exception';
import type { ExceptionFilter } from '../interfaces/exception-filter.interface';
import { toResponse } from './response';

// -------------------------------------------------------------------- errors

/**
 * The error is the reason the request was aborted with (see Context.signal): the client's
 * disconnect, or a signal's own abort (`AbortSignal.timeout()`, `controller.abort()`). An
 * error of the app's own that aborted it (a resilience TimeoutError) is handled as any error.
 */
function isOwnAbort(error: unknown, ctx: Context): boolean {
  if (ctx.req.signal.aborted && error === ctx.req.signal.reason) return true;

  // The request's, or one interceptor's next({ signal }) attempt's.
  return error instanceof DOMException && ctx._call?.isAbortReason(error) === true;
}

export function createErrorHandler(
  filters: ExceptionFilter[],
  onUnhandled: (error: unknown, ctx: Context) => void,
  mappers: readonly ErrorMapper[] = [],
): (error: unknown, ctx: Context) => Response | Promise<Response> {
  const select = createFilterSelector(filters);

  /** The first mapper's HttpException, or undefined. A throwing mapper is itself unhandled. */
  const map = (error: unknown, ctx: Context): HttpException | undefined => {
    for (const mapper of mappers) {
      const mapped: unknown = mapper(error, ctx);

      // Anything but an HttpException (a plain Error, a Response) is ignored.
      if (mapped instanceof HttpException) return mapped;
    }

    return undefined;
  };

  const fallback = (error: unknown, ctx: Context): Response => {
    if (error instanceof HttpException) return error.toResponse();

    // The request's own abort, thrown at a checkpoint: expected, not a bug to log. A client
    // that went away reads nothing; any other abort (an interceptor's timeout signal) is a 503.
    if (isOwnAbort(error, ctx)) {
      return ctx.req.signal.aborted
        ? new Response(null, { status: 499 })
        : Response.json({ statusCode: 503, message: 'Service Unavailable' }, { status: 503 });
    }

    // An observed request (a span, an access log line) records what it failed with.
    failObservedCall(error);
    onUnhandled(error, ctx);

    return Response.json({ statusCode: 500, message: 'Internal Server Error' }, { status: 500 });
  };

  return (error, ctx) => {
    let entry = select(error);

    // Mappers run first, so filters that format HttpExceptions also see mapped errors. A filter
    // that names the error's type in @Catch(...) still receives the original.
    if (mappers.length > 0 && !(error instanceof HttpException) && !entry?.types.length) {
      let mapped: HttpException | undefined;

      try {
        mapped = map(error, ctx);
      } catch (e) {
        return fallback(e, ctx);
      }

      if (mapped !== undefined) {
        error = mapped;
        entry = select(mapped);
      }
    }

    if (!entry) return fallback(error, ctx);

    const filter = entry.filter;

    try {
      const out = filter.catch(error, ctx);

      // Any thenable a filter returns is awaited, not serialized.
      if (isThenable(out))
        return Promise.resolve(out)
          .then((v) => toResponse(v, ctx))
          .catch((e: unknown) => fallback(e, ctx));

      return toResponse(out, ctx);
    } catch (e) {
      return fallback(e, ctx);
    }
  };
}
