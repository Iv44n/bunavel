import type { RpcContext } from '../context/rpc.context';
import type { ReplyFn, StreamPeer } from '../interfaces/transport.interface';
import type { CompiledHandler, Outcome } from '../pipeline/pipeline.types';
import { failedLater, type Verdict, verdictOf } from './dispatch-verdict';
import { isStream } from './handler-run';
import { sendReplies } from './send-replies';
import type { StreamFlow } from './stream-flows';

/** How the server runs one request's handler (see MicroserviceServer.runMessage). */
export interface MessageRunOptions {
  settled?: (verdict: Verdict) => void;
  /** The requester went away (a cancelled call): stop counting the handler in flight. */
  signal?: AbortSignal;
  flow?: { peer: StreamPeer; credit: number | undefined };
  /** The packet's `headers` field (trace context, the request id), if any. */
  headers?: unknown;
}

/**
 * The requester went away: a drain doesn't wait for this handler any more (`done()` runs
 * once), and its stream stops.
 */
export function releaseOnAbort(
  signal: AbortSignal | undefined,
  done: () => void,
  flow: () => StreamFlow | undefined,
): void {
  signal?.addEventListener(
    'abort',
    () => {
      done();
      flow()?.stop('gone');
    },
    { once: true },
  );
}

/**
 * What sends a request's outcome as its replies, after reporting its verdict: nothing when
 * the requester went away (a cancelled call: nobody reads a reply), unless it streams.
 */
export function replier(
  handler: CompiledHandler,
  ctx: RpcContext,
  id: string | number,
  reply: ReplyFn,
  signal: AbortSignal | undefined,
  openFlow: (() => StreamFlow) | undefined,
  warn: (message: string) => void,
  verdict: (v: Verdict) => void,
): (outcome: Outcome) => Promise<boolean> {
  return (outcome) => {
    const v = verdictOf(outcome);

    verdict(v);

    if (signal?.aborted && !isStream(outcome)) return Promise.resolve(false);

    return sendReplies(
      outcome,
      id,
      reply,
      handler.handleError,
      ctx,
      failedLater(v),
      openFlow,
      warn,
    );
  };
}
