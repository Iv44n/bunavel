import { MAX_BODY_BYTES } from '../gen-ai.constants';
import { isObject } from './json-fields';

/** A JSON object from text, or undefined (not JSON, or not an object or array). */
export function parseJson(text: string | undefined): unknown {
  if (text === undefined || text.length > MAX_BODY_BYTES) return undefined;

  try {
    const value: unknown = JSON.parse(text);

    return isObject(value) || Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A request body's text when it can be read without consuming it: a string or bytes, as
 * SDKs send JSON. Streams, forms and blobs are left alone.
 */
export function bodyText(body: RequestInit['body']): string | undefined {
  if (typeof body === 'string') return body;

  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    if (body.byteLength > MAX_BODY_BYTES) return undefined;

    const bytes =
      body instanceof ArrayBuffer
        ? new Uint8Array(body)
        : new Uint8Array(body.buffer, body.byteOffset, body.byteLength);

    try {
      return new TextDecoder().decode(bytes);
    } catch {
      return undefined;
    }
  }

  return undefined;
}

/** A body's text, up to MAX_BODY_BYTES: past it the read is cancelled and nothing returned. */
export async function readBounded(body: ReadableStream<Uint8Array>): Promise<string | undefined> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) break;

    size += value.byteLength;

    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});

      return undefined;
    }

    chunks.push(value);
  }

  return new TextDecoder().decode(Bun.concatArrayBuffers(chunks));
}
