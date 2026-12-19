import type { CachedResponse } from '../interfaces/cached-response.interface';

/** Whether a value read from the cache is a response the route cache stored. */
export function isCachedResponse(value: unknown): value is CachedResponse {
  if (value === null || typeof value !== 'object') return false;

  const v = value as Partial<CachedResponse>;

  return (
    typeof v.status === 'number' &&
    Number.isInteger(v.status) &&
    v.status >= 200 &&
    v.status < 300 &&
    typeof v.body === 'string' &&
    Array.isArray(v.headers) &&
    v.headers.every(
      (h) =>
        Array.isArray(h) && h.length === 2 && typeof h[0] === 'string' && typeof h[1] === 'string',
    )
  );
}
