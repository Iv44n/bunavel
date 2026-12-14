import { iterateInCall, type CallScope, isThenable } from '@bunavel/core/internal';
import type { GraphQLFieldResolver } from 'graphql';
import type { GraphQLContext } from '../interfaces/graphql-context.interface';
import type { SubscriptionOptions } from '../interfaces/resolver-options.interface';
import { executionSignal } from '../utils/graphql-compat';
import { RESET_LOADERS } from './create-context';

const isAsyncIterable = (value: unknown): value is AsyncIterable<unknown> =>
  typeof (value as Partial<AsyncIterable<unknown>> | null)?.[Symbol.asyncIterator] === 'function';

/**
 * The events of `source` that `keep` accepts. Written by hand rather than as an async
 * generator: a generator can't be returned while it awaits the next event, so an
 * unsubscribing client would hold the source open until the next event arrived.
 */
export function filterIterable<T>(
  source: AsyncIterable<T>,
  keep: (value: T) => boolean | Promise<boolean>,
): AsyncIterableIterator<T> {
  const it = source[Symbol.asyncIterator]();

  return {
    async next() {
      for (;;) {
        const result = await it.next();

        if (result.done || (await keep(result.value))) return result;
      }
    },
    async return(value?: unknown) {
      return ((await it.return?.(value)) ?? { done: true, value }) as IteratorResult<T>;
    },
    async throw(error?: unknown) {
      if (it.throw) return it.throw(error);

      throw error;
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  };
}

/** A @Subscription method's `subscribe` (with its filter) and `resolve`, for graphql-js. */
export function subscriptionConfig(
  name: string,
  where: string,
  /** The method's pipeline, run as a call: its result and the call it ran as. */
  run: (...args: Parameters<GraphQLFieldResolver<unknown, unknown>>) => {
    call: CallScope;
    out: unknown;
  },
  options: SubscriptionOptions,
): {
  subscribe: GraphQLFieldResolver<unknown, unknown>;
  resolve: GraphQLFieldResolver<unknown, unknown>;
} {
  const check = (value: unknown): AsyncIterable<unknown> => {
    if (!isAsyncIterable(value))
      throw new TypeError(
        `${where}: a @Subscription method must return an AsyncIterable (got ${typeof value})`,
      );

    return value;
  };

  const filter = options.filter;

  const subscribe: GraphQLFieldResolver<unknown, unknown> = (parent, args, context, info) => {
    const { call, out } = run(parent, args, context, info);

    const wrap = (value: unknown) => {
      const source = check(value);
      // The client left while guards or interceptors ran: nothing will ever return it.
      // graphql 17 aborts its own signal (a WebSocket operation's); 16 has only the call's.
      const signal = executionSignal(info);

      if (signal ? signal.aborted : call.aborted) {
        void Promise.resolve(source[Symbol.asyncIterator]().return?.()).catch(() => {});

        if (!signal) call.throwIfAborted();

        throw signal?.reason instanceof Error
          ? signal.reason
          : new Error('The operation was aborted');
      }

      const events = filter
        ? filterIterable(source, (payload) => filter(payload, args, context as GraphQLContext))
        : source;

      // graphql-js pulls the events outside the call: each step runs in it again.
      return iterateInCall(call, events);
    };

    return isThenable(out) ? Promise.resolve(out).then(wrap) : wrap(out);
  };

  const custom = options.resolve;
  const resolveEvent: GraphQLFieldResolver<unknown, unknown> = custom
    ? (payload, args, context, info) => custom(payload, args, context as GraphQLContext, info)
    : (payload) =>
        typeof payload === 'object' && payload !== null && Object.hasOwn(payload, name)
          ? (payload as Record<string, unknown>)[name]
          : payload;

  // Each event is resolved with fresh loaders, so no value is cached for the subscription's life.
  const resolve: GraphQLFieldResolver<unknown, unknown> = (payload, args, context, info) => {
    (context as { [RESET_LOADERS]?: () => void })[RESET_LOADERS]?.();

    return resolveEvent(payload, args, context, info);
  };

  return { subscribe, resolve };
}
