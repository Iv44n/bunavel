import { isThenable, runInCall } from '@bunavel/core/internal';
import type { BunRequest, Server } from 'bun';
import { isBunFile } from '../../utils/file-responses';
import { Context, type RouteInfo } from '../context';
import type { Routes } from '../router/router';
import type { BunHandler } from './compiler.types';
import { NO_RESPONSE, toResponse } from './response';

/** The response a @Static() route hands Bun, on the handler that stands in for it. */
const NATIVE = Symbol('bunavel:native-response');

type StaticHandler = BunHandler & { [NATIVE]?: Response };

/**
 * Runs a @Static() route's handler once, when routes compile, for the response Bun will send.
 * The context has no real request: a GET for the route's path, with no server, so ctx.ip and
 * ctx.cookies aren't there. A Response the handler builds itself must have a buffered body:
 * Bun refuses a streamed one at listen().
 */
export function staticResponse(
  handler: (ctx: Context) => unknown,
  info: RouteInfo,
  where: string,
): Response {
  const req = new Request(`http://localhost${info.path}`) as unknown as BunRequest;
  const ctx = new Context(req, undefined as unknown as Server<unknown>, info);
  let value: unknown;

  try {
    value = runInCall(ctx, handler);
  } catch (error) {
    throw new Error(`${where}: the @Static() handler failed at startup: ${messageOf(error)}`, {
      cause: error,
    });
  }

  if (isThenable(value))
    throw new Error(`${where}: a @Static() route must return its value synchronously`);

  if (value instanceof ReadableStream || isBunFile(value) || value === NO_RESPONSE)
    throw new Error(
      `${where}: a @Static() route's answer is sent from memory: return a value, not a stream or a file`,
    );

  try {
    return toResponse(value, ctx);
  } catch (error) {
    throw new Error(`${where}: the @Static() handler's answer can't be sent: ${messageOf(error)}`, {
      cause: error,
    });
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The route's handler: a copy of the response for in-process dispatch (app.handle()), and,
 * through nativeRoutes(), the response itself for Bun.serve.
 */
export function staticHandler(response: Response): BunHandler {
  const handler: StaticHandler = () => response.clone();

  handler[NATIVE] = response;

  return handler;
}

/** The table Bun.serve gets: a @Static() route's response in place of its handler. */
export function nativeRoutes(routes: Routes): Routes {
  let out: Routes | undefined;

  for (const [path, methods] of Object.entries(routes)) {
    for (const [method, handler] of Object.entries(methods)) {
      const native = (handler as StaticHandler | undefined)?.[NATIVE];

      if (native === undefined) continue;

      out ??= { ...routes };

      const slot = (out[path] = out[path] === methods ? { ...methods } : out[path]!) as Record<
        string,
        unknown
      >;

      slot[method] = native;
    }
  }

  return out ?? routes;
}
