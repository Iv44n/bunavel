import type { Class } from '@bunavel/core';
import type { RpcContext } from '../context/rpc.context';

/**
 * Runs the rest of the message's pipeline (the next hook, then guards, interceptors,
 * validation and the handler), once, and resolves to the handler's result.
 */
export type PreRequestNext = () => Promise<unknown>;

/**
 * Runs before guards on every message and event a server handles. Call `next()` to go on
 * (inside an AsyncLocalStorage `run()`, to set context for the whole call); return without
 * calling it to answer with what you return; throw to refuse (filters handle the error).
 */
export type PreRequestHookFn = (ctx: RpcContext, next: PreRequestNext) => unknown;

/** A pre-request hook as a class: the provider of the module that lists it (so it can inject services). */
export interface PreRequestHookHandler {
  handle(ctx: RpcContext, next: PreRequestNext): unknown;
}

/** What `registerPreRequestHook()` and the `preRequestHooks` option take. */
export type PreRequestHook =
  | PreRequestHookFn
  | PreRequestHookHandler
  | Class<PreRequestHookHandler>;
