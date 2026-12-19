import { attemptError, type AttemptErrorContext } from './attempt-error';

/**
 * `stream` as the caller reads it: a read that fails is mapped as an attempt's error is, so
 * the attempt's timeout surfaces as an HttpTimeoutError and the caller's abort as its reason,
 * not as the raw error the aborted body throws. Cancelling it cancels `stream`.
 */
export function guardStream(
  stream: ReadableStream<Uint8Array>,
  ctx: AttemptErrorContext,
): ReadableStream<Uint8Array> {
  const reader = stream.getReader();

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();

        if (done) controller.close();
        else controller.enqueue(value);
      } catch (error) {
        controller.error(attemptError(error, ctx));
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}
