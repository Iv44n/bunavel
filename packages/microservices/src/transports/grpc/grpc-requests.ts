import type { GrpcServerCall } from '../../context/grpc.context';

/** Requests read ahead of the handler beyond which reading pauses. */
const HIGH_WATER = 16;

interface ReadableCall extends GrpcServerCall {
  pause(): unknown;
  resume(): unknown;
}

/**
 * The requests of a client-streaming or bidirectional call, as an async iterable: it ends
 * when the client half-closes or cancels, and throws if the request stream fails. Read from
 * the call's events rather than its own async iterator, which destroys the call (its
 * response side too) once the requests end.
 */
export function requestsOf(call: GrpcServerCall): AsyncIterable<unknown> {
  const readable = call as ReadableCall;
  const queue: unknown[] = [];
  let ended = false;
  let failure: { error: unknown } | undefined;
  let wake: (() => void) | undefined;

  const notify = () => {
    const w = wake;

    wake = undefined;
    w?.();
  };

  readable.on('data', (value: never) => {
    queue.push(value);

    if (queue.length >= HIGH_WATER) readable.pause();

    notify();
  });

  const end = () => {
    ended = true;
    notify();
  };

  // grpc-js emits `end` before `cancelled` when a client cancels. Ending on the next timer
  // lets `cancelled` arrive first when the process isn't busy, so `ctx.cancelled` is often
  // already set; under load it isn't, so the end of the requests proves no half-close.
  readable.on('end', () => setTimeout(end, 0));
  readable.on('cancelled', end);
  readable.on('error', (error: never) => {
    // A cancelled call errors too: that's an end, not a failure.
    if (!call.cancelled && !ended) failure = { error };

    end();
  });
  let taken = false;

  return {
    [Symbol.asyncIterator]() {
      if (taken) throw new TypeError('The requests of a call can be iterated once');

      taken = true;

      return {
        async next(): Promise<IteratorResult<unknown>> {
          for (;;) {
            if (queue.length > 0) {
              const value = queue.shift();

              if (queue.length === HIGH_WATER / 2) readable.resume();

              return { value, done: false };
            }

            if (failure) throw failure.error;

            if (ended) return { value: undefined, done: true };

            await new Promise<void>((resolve) => (wake = resolve));
          }
        },
        async return(): Promise<IteratorResult<unknown>> {
          ended = true;
          queue.length = 0;

          return { value: undefined, done: true };
        },
      };
    },
  };
}
