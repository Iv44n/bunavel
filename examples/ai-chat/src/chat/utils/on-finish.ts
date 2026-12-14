/**
 * Wraps an async iterator so `done` runs exactly once, however iteration ends: the source
 * finishes or throws, or the consumer stops early (a client that disconnects), even before the
 * first value. A `finally` in an async generator doesn't cover that last case, since a
 * generator that never started has no `finally` to run.
 */
export function onFinish<T>(source: AsyncIterator<T>, done: () => void): AsyncIterableIterator<T> {
  let finished = false;

  const finish = () => {
    if (finished) return;

    finished = true;
    done();
  };

  return {
    async next() {
      try {
        const result = await source.next();

        if (result.done) finish();

        return result;
      } catch (error) {
        finish();
        throw error;
      }
    },
    async return(value?: unknown) {
      // Release only once the source's own cleanup (its `finally`) has run, so the next turn
      // sees a consistent conversation.
      try {
        return (await source.return?.(value)) ?? { done: true, value: undefined };
      } finally {
        finish();
      }
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  };
}
