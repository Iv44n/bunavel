import type { CachedResponse } from '../interfaces/cached-response.interface';

/** A stored response, again. */
export function replayResponse(entry: CachedResponse): Response {
  const body = entry.body === '' ? null : Buffer.from(entry.body, 'base64');

  return new Response(body, { status: entry.status, headers: entry.headers });
}
