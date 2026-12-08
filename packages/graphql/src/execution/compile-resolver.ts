import { createFilterSelector } from '@bunavel/core/internal';
import { ForbiddenException } from '@bunavel/http';
import type { GqlExecutionContext } from './gql-execution-context';

export interface GqlGuard {
  canActivate(ctx: GqlExecutionContext): boolean | Promise<boolean>;
}
export interface GqlInterceptor {
  intercept(ctx: GqlExecutionContext, next: () => Promise<unknown>): unknown;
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
}

function runGuards(
  guards: GqlGuard[],
  start: number,
  ctx: GqlExecutionContext,
  next: GqlStep,
): unknown {
  for (let i = start; i < guards.length; i++) {
    const result = guards[i]!.canActivate(ctx);
    if (result instanceof Promise) {
      return result.then((ok) => {
        if (!ok) throw new ForbiddenException();
        return runGuards(guards, i + 1, ctx, next);
      });
    }
    if (!result) throw new ForbiddenException();
  }
  return next(ctx);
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
  for (let i = interceptors.length - 1; i >= 0; i--) {
    const interceptor = interceptors[i]!;
    const inner = run;
    run = (ctx) => interceptor.intercept(ctx, async () => inner(ctx));
  }
  if (guards.length > 0) {
    const inner = run;
    run = (ctx) => runGuards(guards, 0, ctx, inner);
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
    return out instanceof Promise ? out.then(settle) : settle(out);
  };
  const pipeline = run;
  return (ctx) => {
    try {
      const out = pipeline(ctx);
      return out instanceof Promise ? out.catch((e: unknown) => handle(e, ctx)) : out;
    } catch (error) {
      return handle(error, ctx);
    }
  };
}
