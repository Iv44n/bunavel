import { isThenable } from '@bunavel/core/internal';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { RpcContext } from '../context/rpc.context';
import type { PreRequestHookFn } from '../interfaces/pre-request-hook.interface';
import { isAsyncIterable } from '../utils/is-async-iterable';
import { isSubscribable } from '../utils/observable';
import type { RpcStep } from './pipeline.types';

export { resolvePreRequestHooks } from './resolve-pre-request-hooks';

type InContext = <R>(fn: () => R) => R;

const noop = () => {};

/**
 * A streamed reply runs after next() resolved, outside the hook: each step of its iteration
 * (or its subscription) runs back inside the context the hook called next() in, so an
 * AsyncLocalStorage the hook set reaches an `async *` handler's body.
 */
function inHookContext(value: unknown, run: InContext): unknown {
  if (isAsyncIterable(value)) {
    return {
      [Symbol.asyncIterator]() {
        const it = run(() => value[Symbol.asyncIterator]());

        return {
          next: (arg?: unknown) => run(() => it.next(arg)),
          return: (arg?: unknown) =>
            it.return ? run(() => it.return!(arg)) : Promise.resolve({ done: true, value: arg }),
          throw: (error?: unknown) =>
            it.throw ? run(() => it.throw!(error)) : Promise.reject(error),
        };
      },
    };
  }

  if (isSubscribable(value))
    return {
      subscribe: (...args: unknown[]) =>
        run(() => (value.subscribe as (...a: unknown[]) => unknown).apply(value, args)),
    };

  return value;
}

/**
 * Puts the hooks in front of `inner`, in order. A hook that calls next() gets the rest's
 * result (its own return value is then ignored, unless it caught the rest's error: then it
 * answers with what it returns); one that never calls it answers with its return value.
 * No hooks, no wrapper.
 */
export function withPreRequestHooks(hooks: readonly PreRequestHookFn[], inner: RpcStep): RpcStep {
  if (hooks.length === 0) return inner;

  const step = (ctx: RpcContext, i: number): unknown => {
    ctx.throwIfAborted();

    if (i === hooks.length) return inner(ctx);

    // 0: next() not called; 1: the rest is running; 2: it rejected; 3: it resolved (`result`).
    let state: 0 | 1 | 2 | 3 = 0;
    let rest: Promise<unknown> | undefined;
    let result: unknown;

    const next = (): Promise<unknown> => {
      if (state !== 0) {
        const again = Promise.reject(
          new Error('next() was called more than once in a pre-request hook'),
        );

        again.catch(noop);

        return again;
      }

      state = 1;
      const run = AsyncLocalStorage.snapshot() as InContext;
      let base: Promise<unknown>;

      try {
        base = Promise.resolve(step(ctx, i + 1));
      } catch (error) {
        base = Promise.reject(error);
      }

      rest = base.then(
        (value) => {
          state = 3;

          return (result = inHookContext(value, run));
        },
        (error: unknown) => {
          state = 2;
          throw error;
        },
      );
      // Whoever awaits it handles the error; a hook that didn't still gets it through settle.
      rest.catch(noop);

      return rest;
    };

    const settle = (value: unknown): unknown => {
      if (state === 0) return value;

      // The rest's result counts, whether the hook returned it or not. If the rest failed and
      // the hook still returned, it handled the error: what it returned answers.
      if (state === 3) return result;

      return state === 2 ? value : rest;
    };

    const out = hooks[i]!(ctx, next);

    return isThenable(out) ? Promise.resolve(out).then(settle) : settle(out);
  };

  return (ctx) => step(ctx, 0);
}
