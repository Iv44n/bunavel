/** How an observed stream ended. */
export type StreamOutcome =
  | { kind: 'done' }
  /** The caller cancelled it. */
  | { kind: 'cancelled' }
  | { kind: 'error'; error: unknown }
  /** The caller dropped it unread (found when it was garbage-collected). */
  | { kind: 'abandoned' };

/** Streams nobody finished or cancelled: settled when collected, so their call still ends. */
const abandoned = new FinalizationRegistry<() => void>((settle) => settle());

/**
 * A copy of `body` that hands each chunk to `onChunk` as the caller reads it: nothing is
 * read ahead or held (high-water mark 0), so the caller sees every chunk when it would have
 * and the stream is never buffered whole. `onEnd` runs once, when it ends, fails, is
 * cancelled (the cancel reaches the server's stream) or is dropped unread.
 */
export function observeStream(
  body: ReadableStream<Uint8Array>,
  onChunk: (chunk: Uint8Array) => void,
  onEnd: (outcome: StreamOutcome) => void,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const token = {};
  let ended = false;

  const settle = (outcome: StreamOutcome) => {
    if (ended) return;

    ended = true;
    abandoned.unregister(token);

    try {
      onEnd(outcome);
    } catch {
      // Telemetry never breaks the caller's stream.
    }
  };

  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        let result: Awaited<ReturnType<typeof reader.read>>;

        try {
          result = await reader.read();
        } catch (error) {
          settle({ kind: 'error', error });
          controller.error(error);

          return;
        }

        if (result.done) {
          settle({ kind: 'done' });
          controller.close();

          return;
        }

        try {
          onChunk(result.value);
        } catch {
          // As above.
        }

        controller.enqueue(result.value);
      },
      cancel(reason) {
        settle({ kind: 'cancelled' });

        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );

  // The held value must not reach `stream`, or it would never be collected.
  abandoned.register(
    stream,
    () => {
      settle({ kind: 'abandoned' });
      reader.cancel().catch(() => {});
    },
    token,
  );

  return stream;
}
