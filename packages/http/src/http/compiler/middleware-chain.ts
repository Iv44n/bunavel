import { isThenable } from '../../utils/is-thenable';
import type { Context } from '../context';
import type { MiddlewareFunction } from '../middleware/middleware.interface';
import type { Responder } from './compiler.types';
import { toResponse } from './response';

/**
 * Wraps `last` in middleware, outermost first. Each middleware's own throw goes through
 * `handleError`, so outer middleware still receive a response from next(). Stays
 * synchronous (no promises) when every middleware and `last` are.
 */
export function composeMiddleware(
  middleware: MiddlewareFunction[],
  last: Responder,
  handleError: (error: unknown, ctx: Context) => Response | Promise<Response>,
): Responder {
  const at = (i: number, ctx: Context): Response | Promise<Response> => {
    if (i === middleware.length) return last(ctx);

    const fn = middleware[i]!;
    let called = false;
    let done = false;
    let nextResult: Response | Promise<Response> | undefined;

    const next = () => {
      const name = fn.name || '(anonymous)';

      if (done) {
        // The caller is detached (a timer, a floating promise), so a throw would go uncaught:
        // report it and hand back a 500 instead. The handler doesn't run.
        return handleError(
          new Error(`Middleware ${name} called next() after it had already finished`),
          ctx,
        );
      }

      if (called) throw new Error(`Middleware ${name} called next() more than once`);

      called = true;

      return (nextResult = at(i + 1, ctx));
    };

    const settle = (value: unknown): Response | Promise<Response> => {
      done = true;

      if (value instanceof Response) return value;

      if (value === undefined) {
        if (called) return nextResult!;

        return handleError(
          new Error(
            `Middleware ${fn.name || '(anonymous)'} neither returned a response nor called next()`,
          ),
          ctx,
        );
      }

      try {
        return toResponse(value, ctx);
      } catch (error) {
        return handleError(error, ctx);
      }
    };

    try {
      const out = fn(ctx, next);

      // Any thenable, not just native promises, is awaited rather than serialized.
      return isThenable(out)
        ? Promise.resolve(out).then(settle, (error: unknown) => {
            done = true;

            return handleError(error, ctx);
          })
        : settle(out);
    } catch (error) {
      done = true;

      return handleError(error, ctx);
    }
  };

  return (ctx) => at(0, ctx);
}
