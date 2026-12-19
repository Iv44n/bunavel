import type { BodyInit } from 'bun';
import type { HttpRequestOptions } from '../interfaces/http-request-options.interface';

/**
 * The body to send: `json` serialized (with `content-type: application/json` unless
 * `headers` has one), or `body` as it is. fetch sets the content type of FormData,
 * URLSearchParams and typed Blobs itself.
 */
export function encodeBody(
  options: Pick<HttpRequestOptions, 'json' | 'body'>,
  headers: Headers,
): BodyInit | null {
  if (options.json !== undefined) {
    if (options.body !== undefined && options.body !== null)
      throw new TypeError('HttpClient: give a request json or body, not both');

    if (!headers.has('content-type')) headers.set('content-type', 'application/json');

    return JSON.stringify(options.json);
  }

  return options.body ?? null;
}
