import { bindEnhancer, type Class, type ModuleRef } from '@bunavel/core/internal';
import type { GqlExceptionFilter, GqlGuard, GqlInterceptor } from './compile-resolver';
import type { GqlExecutionContext } from './gql-execution-context';

type Enhancer<T> = Class<T> | T;

// A request-scoped enhancer class becomes a stand-in that forwards to the request's instance.

export const bindGuards = (mod: ModuleRef, items: readonly unknown[]): GqlGuard[] =>
  items.map((item) =>
    bindEnhancer<GqlGuard, GqlExecutionContext>(mod, item as Enhancer<GqlGuard>, (get) => ({
      canActivate: (ctx) => get(ctx).canActivate(ctx),
    })),
  );

export const bindInterceptors = (mod: ModuleRef, items: readonly unknown[]): GqlInterceptor[] =>
  items.map((item) =>
    bindEnhancer<GqlInterceptor, GqlExecutionContext>(
      mod,
      item as Enhancer<GqlInterceptor>,
      (get) => ({
        intercept: (ctx, next) => get(ctx).intercept(ctx, next),
      }),
    ),
  );

export const bindFilters = (mod: ModuleRef, items: readonly unknown[]): GqlExceptionFilter[] =>
  items.map((item) =>
    bindEnhancer<GqlExceptionFilter, GqlExecutionContext>(
      mod,
      item as Enhancer<GqlExceptionFilter>,
      (get, cls) => ({
        catch: (error, ctx) => get(ctx).catch(error, ctx),
        // Filter selection reads @Catch() types from the instance's constructor.
        constructor: cls,
      }),
    ),
  );
