import { NO_RESPONSE } from '../../compiler/response';

/**
 * A value toResponse() sends as it is rather than as JSON, so it never runs through a response
 * schema: a Response, a Blob (a `Bun.file()` too), a ReadableStream, an ArrayBuffer, a
 * Uint8Array, or NO_RESPONSE. Kept in step with toResponse(): anything else is JSON-encoded,
 * so it must be checked (another typed array is sent as a JSON object).
 */
export function isRawBody(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return value === NO_RESPONSE;

  return (
    value instanceof Response ||
    value instanceof Blob ||
    value instanceof ReadableStream ||
    value instanceof ArrayBuffer ||
    value instanceof Uint8Array
  );
}
