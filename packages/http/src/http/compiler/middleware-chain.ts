import { isThenable } from '@bunavel/core/internal';
import type { Context } from '../context';
import { applyPasses, laterPasses } from '../middleware/header-passes';
import type { HeaderPass } from '../middleware/middleware-hooks';
import type { MiddlewareFunction } from '../middleware/middleware.interface';
import type { Responder } from './compiler.types';
import { toResponse } from './response';

/**
 * Wraps `last` in middleware, outermost first. Each middleware's own throw goes through
 * `handleError`, so outer middleware still receive a response from next(). Stays
 * synchronous (no promises) when every middleware and `last` are.
 *
 * A middleware that answers or throws without calling next() skips the ones after it: the
 * header-adding ones among those (CORS, security headers) still put their headers on that
 * response (see HeaderPass). Responses that went through the whole chain pay nothing for it.
 */
export function composeMiddleware(
  middleware: MiddlewareFunction[],
  last: Responder,
  handleError: (error: unknown, ctx: Context) => Response | Promise<Response>,
): Responder {
  const later = laterPasses(middleware);
  let run = last;

  // One function per layer, built once: a request allocates only each layer's next().
  for (let i = middleware.length - 1; i >= 0; i--) {
    run = layer(middleware[i]!, later?.[i], run, handleError);
  }

  return run;
}

function layer(
  fn: MiddlewareFunction,
  passes: HeaderPass[] | undefined,
  inner: Responder,
  handleError: (error: unknown, ctx: Context) => Response | Promise<Response>,
): Responder {
  const name = fn.name || '(anonymous)';

  return (ctx) => {
    let called = false;
    let done = false;
    let nextResult: Response | Promise<Response> | undefined;

    const next = () => {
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

      return (nextResult = inner(ctx));
    };

    try {
      const out = fn(ctx, next);

      // Any thenable, not just native promises, is awaited rather than serialized.
      if (isThenable(out)) {
        return Promise.resolve(out).then(
          (value) => {
            done = true;

            return settle(value, called, nextResult, ctx, passes, name, handleError);
          },
          (error: unknown) => {
            done = true;

            return early(passes, called, ctx, handleError(error, ctx));
          },
        );
      }

      done = true;

      return settle(out, called, nextResult, ctx, passes, name, handleError);
    } catch (error) {
      done = true;

      return early(passes, called, ctx, handleError(error, ctx));
    }
  };
}

/** A middleware's return value, as the response its layer sends. */
function settle(
  value: unknown,
  called: boolean,
  nextResult: Response | Promise<Response> | undefined,
  ctx: Context,
  passes: HeaderPass[] | undefined,
  name: string,
  handleError: (error: unknown, ctx: Context) => Response | Promise<Response>,
): Response | Promise<Response> {
  if (value instanceof Response) return early(passes, called, ctx, value);

  if (value === undefined) {
    if (called) return nextResult!;

    return early(
      passes,
      called,
      ctx,
      handleError(
        new Error(`Middleware ${name} neither returned a response nor called next()`),
        ctx,
      ),
    );
  }

  try {
    return early(passes, called, ctx, toResponse(value, ctx));
  } catch (error) {
    return early(passes, called, ctx, handleError(error, ctx));
  }
}

/** An early answer (next() never called) gets the skipped middleware's headers. */
function early(
  passes: HeaderPass[] | undefined,
  called: boolean,
  ctx: Context,
  res: Response | Promise<Response>,
): Response | Promise<Response> {
  return passes === undefined || called ? res : applyPasses(passes, ctx, res);
}
