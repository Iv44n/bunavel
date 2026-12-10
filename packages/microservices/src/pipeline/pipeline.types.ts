import type { StandardSchemaV1 } from '@bunavel/core';
import type { CanActivate, ExceptionFilter, Interceptor, RouteInfo } from '@bunavel/http';
import type { RpcContext } from '../context/rpc.context';
import type { PreRequestHookFn } from '../interfaces/pre-request-hook.interface';

export type RpcStep = (ctx: RpcContext) => unknown;
export type RpcGuard = CanActivate<RpcContext>;
export type RpcInterceptor = Interceptor<RpcContext>;
export type RpcExceptionFilter = ExceptionFilter<never, RpcContext>;

/**
 * What a handler produced: a value to reply with (maybe an async iterable), or an error to
 * send. `internal` marks an error no filter handled that isn't an RpcException (an
 * "internal error": replied as Internal server error, or an event handler that failed so).
 * `rejected` marks an error (handled by a filter or not) raised before the handler method
 * ran: a guard denied the message, its payload failed validation, an interceptor threw.
 * `error` is the error itself, as thrown, before it was serialized into `err`.
 */
export type Outcome =
  | { ok: true; value: unknown; rejected?: boolean }
  | { ok: false; err: unknown; internal?: boolean; rejected?: boolean; error?: unknown };

export type ErrorHandler = (error: unknown, ctx: RpcContext) => Outcome | Promise<Outcome>;

export interface CompileHandlerInput {
  info: RouteInfo;
  kind: 'message' | 'event';
  handler: RpcStep;
  schema: StandardSchemaV1 | undefined;
  guards: RpcGuard[];
  interceptors: RpcInterceptor[];
  /** Most specific first: method → class → global. */
  filters: RpcExceptionFilter[];
  onUnhandled: (error: unknown, ctx: RpcContext) => void;
  /** Logs a warning: an event handler that was aborted. */
  warn?: (message: string) => void;
  /** Some stage needs request-scoped providers: each message gets a RequestScope. */
  scoped: boolean;
  /** @CancelOnDisconnect(): the outermost interceptor's next() rejects when the call is cancelled. */
  cancelOnDisconnect?: boolean;
  /** The server's pre-request hooks, run before guards, in order. */
  preRequestHooks?: readonly PreRequestHookFn[];
}

/** One handler, compiled once at startup. */
export interface CompiledHandler {
  readonly info: RouteInfo;
  readonly kind: 'message' | 'event';
  readonly scoped: boolean;
  run(ctx: RpcContext): Outcome | Promise<Outcome>;
  /** For errors a streamed reply throws midway: filters, then serialization. */
  handleError: ErrorHandler;
}
