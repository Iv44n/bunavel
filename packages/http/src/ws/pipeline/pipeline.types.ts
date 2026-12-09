import type { StandardSchemaV1 } from '@bunavel/core';
import type { RouteInfo } from '../../http/context';
import type { CanActivate } from '../../http/interfaces/can-activate.interface';
import type { ExceptionFilter } from '../../http/interfaces/exception-filter.interface';
import type { Interceptor } from '../../http/interfaces/interceptor.interface';
import type { WsContext } from '../context/ws-context';
import type { WsErrorPayload } from '../wire';

export type WsStep = (ctx: WsContext) => unknown;
export type WsGuard = CanActivate<WsContext>;
export type WsInterceptor = Interceptor<WsContext>;
export type WsExceptionFilter = ExceptionFilter<never, WsContext>;

/**
 * What a message produced: a value to reply with (a filter's included), or the payload of
 * an `exception` event. No payload: nothing to send (the connection closed under it).
 */
export type WsOutcome =
  | { ok: true; value: unknown }
  | { ok: false; payload: WsErrorPayload | undefined };

export type WsErrorHandler = (error: unknown, ctx: WsContext) => WsOutcome | Promise<WsOutcome>;

export interface CompileMessageInput {
  info: RouteInfo;
  handler: WsStep;
  schema: StandardSchemaV1 | undefined;
  guards: WsGuard[];
  interceptors: WsInterceptor[];
  /** Most specific first: method → class → global. */
  filters: WsExceptionFilter[];
  /** An error nothing handled (logged). */
  report: (error: unknown, ctx: WsContext) => void;
  /** @CancelOnDisconnect(): the outermost interceptor's next() rejects when the connection closes. */
  cancelOnDisconnect?: boolean;
  /** Some stage needs request-scoped providers: messages run in the connection's scope. */
  scoped: boolean;
}

/** One `@SubscribeMessage` handler, compiled once at startup. */
export interface CompiledMessage {
  readonly info: RouteInfo;
  readonly scoped: boolean;
  /** Runs the message and sends what it produced (a reply, a stream, an exception). */
  dispatch(ctx: WsContext): void;
}
