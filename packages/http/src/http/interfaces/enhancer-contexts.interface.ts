import type { WsContext } from '../../ws/context/ws-context';
import type { Context } from '../context';
import type { CanActivate } from './can-activate.interface';
import type { ExceptionFilter } from './exception-filter.interface';
import type { Interceptor } from './interceptor.interface';

/**
 * The contexts guards, interceptors and filters can be written for, by name. `@UseGuards()`,
 * `@UseInterceptors()` and `@UseFilters()` take an enhancer for any of them. A transport
 * registers its own (`@bunavel/microservices` adds `rpc`; gateway messages are `ws`):
 *
 *   declare module '@bunavel/http' { interface EnhancerContexts { rpc: RpcContext } }
 */
export interface EnhancerContexts {
  http: Context;
  /** A gateway's `@SubscribeMessage` handlers. */
  ws: WsContext;
}

/** Any registered enhancer context. */
export type EnhancerContext = EnhancerContexts[keyof EnhancerContexts];

/** A guard written for any registered context. */
export type AnyGuard = EnhancerContext extends infer C
  ? C extends unknown
    ? CanActivate<C>
    : never
  : never;

/** An interceptor written for any registered context. */
export type AnyInterceptor = EnhancerContext extends infer C
  ? C extends unknown
    ? Interceptor<C>
    : never
  : never;

/** An exception filter written for any registered context. */
export type AnyExceptionFilter = EnhancerContext extends infer C
  ? C extends unknown
    ? ExceptionFilter<never, C>
    : never
  : never;
