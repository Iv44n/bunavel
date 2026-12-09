import type { Instrumentation } from '@bunavel/core/internal';
import type { HeldScopes } from './held-scopes';
import type { BunRequest, Server } from 'bun';
import type { Context, RouteInfo } from '../context';
import type { ErrorMapper } from '../error-mapping/error-mapper.interface';
import type { CanActivate } from '../interfaces/can-activate.interface';
import type { ExceptionFilter } from '../interfaces/exception-filter.interface';
import type { Interceptor } from '../interfaces/interceptor.interface';
import type { RouteSchemas } from '../interfaces/route-schemas.interface';
import type { MiddlewareFunction } from '../middleware/middleware.interface';
import type { SseOptions } from '../sse/sse.interface';

export type Step = (ctx: Context) => unknown;
export type MiddlewareSelector = (req: BunRequest) => MiddlewareFunction[] | null;

export type BunHandler = (
  req: BunRequest,
  server: Server<unknown>,
) => Response | undefined | Promise<Response | undefined>;

export interface CompileInput {
  info: RouteInfo;
  handler: Step;
  schemas: RouteSchemas | undefined;
  guards: CanActivate[];
  interceptors: Interceptor[];
  /** Most specific first: method → controller → global. */
  filters: ExceptionFilter[];
  /**
   * Outermost first. They see the final response, including ones produced by filters.
   * A selector picks them per request (path-dependent targets); it returns the same array
   * for the same selection, and null when the request no longer fits the route (404).
   */
  middleware?: MiddlewareFunction[] | MiddlewareSelector;
  /** Answers a request the selector refuses (normally the app's 404 handling). */
  onMismatch?: BunHandler;
  onUnhandled: (error: unknown, ctx: Context) => void;
  /** An @Sse() route: what the pipeline (interceptors included) produces is streamed as events. */
  sse?: SseOptions;
  /** @CancelOnDisconnect(): the outermost interceptor's next() rejects when the client leaves. */
  cancelOnDisconnect?: boolean;
  /** Where a scoped request's scope waits for work an abort left running (the app's). */
  held?: HeldScopes;
  /** Turn known non-HTTP errors (database constraints, ...) into HttpExceptions. */
  mappers?: ErrorMapper[];
  /**
   * Some stage needs request-scoped providers: each request gets a RequestScope on
   * `ctx._scope`, ended once the response is ready. Routes without it are compiled
   * exactly as before.
   */
  scoped?: boolean;
  /** The app's observability hooks: requests are observed while it has observers. */
  instrumentation?: Instrumentation;
}

export type Responder = (ctx: Context) => Response | Promise<Response>;
