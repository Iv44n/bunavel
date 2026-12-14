import type { InterceptorNext } from '@bunavel/core';
import { createFilterSelector, nextOf, isThenable } from '@bunavel/core/internal';
import { ForbiddenException, ServiceUnavailableException } from '@bunavel/http';
import type { GqlExecutionContext } from './gql-execution-context';

export interface GqlGuard {
  canActivate(ctx: GqlExecutionContext): boolean | Promise<boolean>;
}
export interface GqlInterceptor {
  intercept(ctx: GqlExecutionContext, next: InterceptorNext): unknown;
}
export interface GqlExceptionFilter {
  catch(error: unknown, ctx: GqlExecutionContext): unknown;
}

export type GqlStep = (ctx: GqlExecutionContext) => unknown;

export interface CompileResolverInput {
  /** Calls the method: builds its parameters (validating @Args schemas) and invokes it. */
  call: GqlStep;
  guards: GqlGuard[];
  interceptors: GqlInterceptor[];
  /** Most specific first: method → class → global. */
  filters: GqlExceptionFilter[];
  /** Reports an error a call raised after it was aborted (nobody awaits it any more). */
  onLate?: (error: unknown, ctx: GqlExecutionContext) => void;
  /** @CancelOnDisconnect(): the outermost interceptor's next() rejects when the client leaves. */
  cancelOnDisconnect?: boolean;
}

function runGuards(
  guards: GqlGuard[],
  start: number,
  ctx: GqlExecutionContext,
  next: GqlStep,
): unknown {
  for (let i = start; i < guards.length; i++) {
    ctx.throwIfAborted();
    const result = guards[i]!.canActivate(ctx);

    // Any thenable is awaited: as a value it would be truthy and let the call through.
    if (isThenable(result)) {
      return Promise.resolve(result).then((ok) => {
        if (!ok) throw new ForbiddenException();

        return runGuards(guards, i + 1, ctx, next);
      });
    }

    if (!result) throw new ForbiddenException();
  }

  return next(ctx);
}

function throwAbort(error: unknown, ctx: GqlExecutionContext): never {
  if (error instanceof DOMException && ctx._call?.isAbortReason(error) === true)
    throw new ServiceUnavailableException('The operation was aborted', { cause: error });

  throw error;
}

/**
 * One function per resolver method, built at boot, in the order HTTP routes use: guards →
 * interceptors → argument validation → method. Stages it doesn't use are absent; with none,
 * it is the method call itself.
 *
 * An error goes to the first filter whose @Catch() matches. What the filter returns becomes
 * the field's value, unless it is an Error: that is the field's error (return or throw a
 * GraphQLError to choose its message and extensions). Unfiltered errors reach graphql-js,
 * and the response formatter maps them (HttpException → extensions.code).
 */
export function compileResolver(input: CompileResolverInput): GqlStep {
  const { guards, interceptors, filters } = input;
  let run = input.call;

  if (guards.length > 0 || interceptors.length > 0) {
    // A checkpoint before the method: a call aborted while a stage ran stops here.
    const call = run;

    run = (ctx) => {
      ctx.throwIfAborted();

      return call(ctx);
    };
  }

  const onLate = input.onLate ?? (() => {});

  for (let i = interceptors.length - 1; i >= 0; i--) {
    const interceptor = interceptors[i]!;
    const inner = run;
    const watchClient = i === 0 && input.cancelOnDisconnect === true;

    run = (ctx) => {
      ctx.throwIfAborted();

      return interceptor.intercept(ctx, nextOf(ctx, inner, watchClient, onLate));
    };
  }

  if (guards.length > 0) {
    const inner = run;

    run = (ctx) => runGuards(guards, 0, ctx, inner);
  }

  if (interceptors.length > 0) {
    // An interceptor's abort that no one turned into an error of their own (an
    // AbortSignal.timeout() reason): a SERVICE_UNAVAILABLE field error, not a logged bug.
    const inner = run;

    run = (ctx) => {
      try {
        const out = inner(ctx);

        return isThenable(out)
          ? Promise.resolve(out).catch((e: unknown) => throwAbort(e, ctx))
          : out;
      } catch (error) {
        return throwAbort(error, ctx);
      }
    };
  }

  if (filters.length === 0) return run;

  const select = createFilterSelector(filters);

  const handle = (error: unknown, ctx: GqlExecutionContext): unknown => {
    const entry = select(error);

    if (!entry) throw error;

    const settle = (value: unknown) => {
      if (value instanceof Error) throw value;

      return value;
    };

    const out = entry.filter.catch(error, ctx);

    return isThenable(out) ? Promise.resolve(out).then(settle) : settle(out);
  };

  const pipeline = run;

  return (ctx) => {
    try {
      const out = pipeline(ctx);

      // Any thenable, so its rejection reaches the filters too.
      return isThenable(out) ? Promise.resolve(out).catch((e: unknown) => handle(e, ctx)) : out;
    } catch (error) {
      return handle(error, ctx);
    }
  };
}
