import { RequestScope } from '@bunavel/core';
import type { Context } from '../context';
import { type HeldScopes, UNTRACKED } from './held-scopes';
import type { SseSource } from '../sse/sse.interface';
import type { Responder } from './compiler.types';

/**
 * Run `run` with a fresh RequestScope on ctx, and end the scope (onRequestDestroy hooks)
 * once the response is ready, unless a WebSocket connection took it over. Stays
 * synchronous when `run` is. Work an abort left running (an interceptor's next(), a
 * @Timeout on the handler) still uses the scope's providers: the scope ends once that
 * settles, within `held`'s cap (see HeldScopes). The response doesn't wait.
 */
export function withScope(
  ctx: Context,
  run: Responder,
  held: HeldScopes = UNTRACKED,
): Response | Promise<Response> {
  const scope = (ctx._scope = new RequestScope(ctx));
  let out: Response | Promise<Response>;

  try {
    out = run(ctx);
  } catch (error) {
    finish(ctx, scope, undefined, held);
    throw error;
  }

  if (out instanceof Promise) {
    return out.then(
      (res) => {
        finish(ctx, scope, res, held);

        return res;
      },
      (error: unknown) => {
        finish(ctx, scope, undefined, held);
        throw error;
      },
    );
  }

  finish(ctx, scope, out, held);

  return out;
}

function finish(
  ctx: Context,
  scope: RequestScope,
  res: Response | undefined,
  held: HeldScopes,
): void {
  if (!ctx._call) return endScope(scope, res);

  held.endWhenSettled(ctx, () => endScope(scope, res));
}

/** Scoped @Sse() responses whose stream ends their scope (see scopedStream). */
export const streaming = new WeakMap<RequestScope, Response>();

/**
 * An @Sse() source on a request-scoped route: its providers stay alive until the stream
 * ends (finished, failed or closed by the client), so the scope ends then, not when the
 * Response is returned.
 */
export function scopedStream(value: unknown, ctx: Context): { source: SseSource; owns: boolean } {
  const scope = ctx._scope;
  const source = value as SseSource;
  const isAsync =
    typeof (source as Partial<AsyncIterable<unknown>>)?.[Symbol.asyncIterator] === 'function';
  const isSync =
    typeof source !== 'string' &&
    typeof (source as Partial<Iterable<unknown>>)?.[Symbol.iterator] === 'function';

  // HEAD, invalid sources and a client that already left (Bun won't read the body, and the
  // abort event has fired) end the scope as usual, in withScope.
  if (!scope || ctx.req.method === 'HEAD' || (!isAsync && !isSync) || ctx.req.signal.aborted) {
    return { source, owns: false };
  }

  let ended = false;

  const end = () => {
    if (!ended) {
      ended = true;
      void scope.end();
    }
  };

  // A response dropped before Bun reads it never starts the source: the client's abort ends it.
  ctx.req.signal.addEventListener('abort', end, { once: true });
  const wrapped: SseSource = {
    [Symbol.asyncIterator](): AsyncIterator<unknown> {
      const it: AsyncIterator<unknown> | Iterator<unknown> = isAsync
        ? (source as AsyncIterable<unknown>)[Symbol.asyncIterator]()
        : (source as Iterable<unknown>)[Symbol.iterator]();

      return {
        async next() {
          try {
            const result = await it.next();

            if (result.done) end();

            return result;
          } catch (error) {
            end();
            throw error;
          }
        },
        async return(v?: unknown) {
          try {
            return (await it.return?.(v)) ?? { done: true, value: v };
          } finally {
            end();
          }
        },
      };
    },
  };

  return { source: wrapped, owns: true };
}

/**
 * End a request's scope once its response is final, unless something else owns it now: a
 * WebSocket connection (detached), or the event stream of the very response being returned.
 * A scoped SSE response that was replaced (middleware, filters) or thrown away ends here.
 */
function endScope(scope: RequestScope, res: Response | undefined): void {
  if (scope.detached) return;

  const owner = streaming.get(scope);

  // The SSE Response itself, or middleware's re-wrap of the same stream (new Response(res.body)).
  if (res !== undefined && owner !== undefined && (owner === res || owner.body === res.body))
    return;

  // end() never rejects: hook errors are logged.
  void scope.end();
}
