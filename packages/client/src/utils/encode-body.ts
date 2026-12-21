import type { BodyInput } from '../client.types';

const isJsonType = (type: string) => /[/+]json\b/i.test(type);

/**
 * A request body for fetch. `callType` is the content type the call itself set, if any.
 *
 * - FormData and URLSearchParams: fetch sets the content type (a FormData needs its boundary),
 *   so a content-type header is dropped.
 * - Blobs, buffers and streams go as they are, typed by the call, else by the Blob's own type;
 *   a client-wide content type doesn't apply to them.
 * - A string goes as it is when the content type isn't JSON.
 * - Anything else is sent as JSON.
 */
export function encodeBody(
  body: unknown,
  headers: Headers,
  callType: string | null,
): BodyInput | undefined {
  if (body === undefined) return undefined;

  if (body instanceof FormData || body instanceof URLSearchParams) {
    headers.delete('content-type');

    return body;
  }

  if (
    body instanceof Blob ||
    body instanceof ReadableStream ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body)
  ) {
    if (!callType) headers.delete('content-type');

    if (!callType && body instanceof Blob && body.type) headers.set('content-type', body.type);

    return body as BodyInput;
  }

  const type = headers.get('content-type');

  if (typeof body === 'string' && type && !isJsonType(type)) return body;

  if (!type) headers.set('content-type', 'application/json');

  return JSON.stringify(body);
}
