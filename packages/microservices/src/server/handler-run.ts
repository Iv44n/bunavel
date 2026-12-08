import { RequestScope } from '@bunavel/core';
import { RpcContext } from '../context/rpc.context';
import type { CompiledHandler } from '../pipeline/pipeline.types';

/** The RpcContext one handler runs with (and its RequestScope, if the handler needs one). */
export function handlerContext(
  handler: CompiledHandler,
  route: string,
  data: unknown,
  context: (pattern: string) => object,
  id: string | number | undefined,
): RpcContext {
  const ctx = new RpcContext(route, data, context(route), handler.info, id);
  if (handler.scoped) ctx._scope = new RequestScope(ctx);
  return ctx;
}

/**
 * A handler ended: end its scope, then settle (an ack, a nack) and only then drop it from
 * the in-flight count (`done`), so a drain waits for the settle.
 */
export function finishRun(ctx: RpcContext, done: () => void, settled?: () => void): void {
  const ended = ctx._scope?.end();
  const finished = settled
    ? () => {
        try {
          settled();
        } finally {
          done();
        }
      }
    : done;
  if (ended) void ended.then(finished);
  else finished();
}
