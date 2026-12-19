/**
 * Whether a body can be sent again on a retry: a string, bytes, a Blob, FormData,
 * URLSearchParams, or a function that makes a fresh async iterable (Bun calls it per fetch;
 * probed, not in Bun's docs, and covered by the retry tests). A stream, an iterable or a
 * generator is drained by its first send, and would go out empty the second time.
 */
export function isReplayableBody(body: unknown): boolean {
  return (
    body === null ||
    body === undefined ||
    typeof body === 'string' ||
    typeof body === 'function' ||
    body instanceof Blob ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body) ||
    body instanceof FormData ||
    body instanceof URLSearchParams
  );
}
