import type { CompiledHandler, Outcome } from '../pipeline/pipeline.types';
import { failedLater, verdictOf, type Verdict } from './dispatch-verdict';
import { finishRun, handlerContext, runHandler } from './handler-run';
import type { Abandon } from './server-logger';
import type { InFlight } from './in-flight';
import { drainEvent } from './send-replies';
import type { Instrumentation } from '@bunavel/core/internal';
import { beginMessage, messageEnd } from './observe-message';

export interface EventEnv {
  inflight: InFlight;
  logger: { error(message: string, error?: unknown): void };
  warn: (message: string) => void;
  abandon: Abandon;
  instrumentation?: Instrumentation;
  /** The transport's name, for observed calls. */
  transport: string;
}

/**
 * Runs one event handler, counted in flight: its async iterable or Observable is drained,
 * a failure logged, and `settled` gets how it ended.
 */
export function runEvent(
  env: EventEnv,
  handler: CompiledHandler,
  route: string,
  data: unknown,
  context: (pattern: string) => object,
  settled?: (verdict: Verdict) => void,
  /** The packet's `headers` field (trace context, the request id), if any. */
  headers?: unknown,
): void {
  const done = env.inflight.start();
  const ctx = handlerContext(handler, route, data, context, undefined, undefined, headers);
  const call = beginMessage(env.instrumentation, env.transport, ctx, headers);
  let verdict: Verdict = { internalError: false, rejected: false, failed: false };

  const drain = (outcome: Outcome) => {
    verdict = verdictOf(outcome);

    return drainEvent(outcome, handler.handleError, ctx, failedLater(verdict), env.warn);
  };

  const go = () => {
    const out = runHandler(handler, ctx);

    (out instanceof Promise ? out.then(drain) : drain(out))
      .then((internal) => void (verdict.internalError ||= internal))
      .catch((error: unknown) => {
        verdict.internalError = true;

        if (!verdict.failed) {
          verdict.failed = true;
          verdict.error = error;
        }

        env.logger.error(`Event handler for "${route}" failed`, error);
      })
      .finally(() => {
        call?.end(messageEnd(verdict));
        finishRun(ctx, done, settled && (() => settled(verdict)), env.abandon);
      });
  };

  if (call) call.runOn(ctx, go);
  else go();
}
