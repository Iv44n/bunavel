import { createFilterSelector } from '@bunavel/core/internal';
import type { RpcContext } from '../context/rpc.context';
import { RpcException } from '../exceptions/rpc.exception';
import { isThenable } from '../utils/is-async-iterable';
import type { ErrorHandler, Outcome, RpcExceptionFilter } from './pipeline.types';
import { serializeError } from './serialize-error';

/**
 * Errors from guards, interceptors and the handler go to the first matching filter
 * (selected as on HTTP routes, cached per error type). What a filter returns is sent as the
 * reply; what it throws is sent as the error. No filter: the error is serialized as Nest does.
 * For events nothing is sent: an error no filter handled is reported to `onUnhandled`.
 */
export function createErrorHandler(
  filters: RpcExceptionFilter[],
  onUnhandled: (error: unknown, ctx: RpcContext) => void,
  kind: 'message' | 'event',
): ErrorHandler {
  const select = createFilterSelector(filters);
  const fail = (error: unknown, ctx: RpcContext): Outcome => {
    if (kind === 'event') {
      onUnhandled(error, ctx);
      return { ok: false, err: undefined, internal: !(error instanceof RpcException) };
    }
    let internal = false;
    const err = serializeError(error, (e) => {
      internal = true;
      onUnhandled(e, ctx);
    });
    return { ok: false, err, internal };
  };
  return (error, ctx) => {
    const entry = select(error);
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
