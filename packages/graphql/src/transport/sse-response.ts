import { sse, type Context, type SseMessage } from '@bunavel/http';
import type { ExecutionResult } from 'graphql';
import type { GraphQLEngine, Outcome } from '../execution/graphql-engine';

/**
 * An operation's results as Server-Sent Events, in graphql-sse's "distinct connections"
 * format: a `next` event per result, then `complete`. A client that disconnects stops the
 * subscription (its source is returned). `done` runs once, when the stream ends either way.
 */
export function sseResponse(
  engine: GraphQLEngine,
  http: Context,
  outcome: Outcome,
  done: () => void,
): Response {
  const next = (result: ExecutionResult): SseMessage => ({
    event: 'next',
    data: engine.format(result, http),
  });
  const complete: SseMessage = { event: 'complete', data: '' };
  let finished = false;

  const finish = () => {
    if (!finished) {
      finished = true;
      done();
    }
  };

  let source: AsyncIterable<SseMessage>;

  if (outcome.kind === 'result') {
    const messages = [next(outcome.result), complete];

    source = {
      [Symbol.asyncIterator]: () => {
        let i = 0;

        return {
          next: async () => {
            if (i < messages.length) return { done: false, value: messages[i++]! };

            finish();

            return { done: true, value: undefined };
          },
          return: async () => {
            finish();

            return { done: true, value: undefined };
          },
        };
      },
    };
  } else {
    const it = outcome.stream[Symbol.asyncIterator]();
    // 'open' → (a last next, then) 'complete' sent → 'done'.
    let state: 'open' | 'completing' | 'done' = 'open';

    source = {
      [Symbol.asyncIterator]: () => ({
        next: async (): Promise<IteratorResult<SseMessage>> => {
          if (state === 'completing') {
            state = 'done';

            return { done: false, value: complete };
          }

          if (state === 'done') {
            finish();

            return { done: true, value: undefined };
          }

          try {
            const r = await it.next();

            if (!r.done) return { done: false, value: next(r.value) };

            state = 'done';

            return { done: false, value: complete };
          } catch (error) {
            // The client went away (graphql 17 rejects the aborted execution): nobody reads
            // the stream any more, and nothing went wrong.
            if (http.aborted) {
              state = 'done';
              finish();

              return { done: true, value: undefined };
            }

            // A failing source ends the operation like a field error would: a (masked,
            // reported) error result, then complete, so the client isn't left waiting.
            state = 'completing';

            return { done: false, value: next({ errors: [engine.toGraphQLError(error)] }) };
          }
        },
        // Called as soon as the client goes away, even while next() waits for an event.
        return: async (): Promise<IteratorResult<SseMessage>> => {
          state = 'done';

          try {
            await it.return?.();
          } catch (error) {
            // The client went away mid-operation (graphql 17 rejects the aborted execution):
            // nobody is waiting, and nothing went wrong.
            if (!http.aborted) throw error;
          } finally {
            finish();
          }

          return { done: true, value: undefined };
        },
      }),
    };
  }

  return sse(http, source, {}, (error) => engine.reportError(error, http));
}
