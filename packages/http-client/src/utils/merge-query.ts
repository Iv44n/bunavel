import type { QueryParams } from '../http-client.types';

/**
 * Query params merged by key, as headers are: the client's, then the URL's own, then the
 * request's. A key a later source has replaces every value of it an earlier one set; a value
 * of `undefined` or `null` removes the key, and an array repeats it.
 */
export function mergeQuery(
  client: QueryParams | undefined,
  own: URLSearchParams,
  request: QueryParams | undefined,
): URLSearchParams {
  const params = new URLSearchParams();

  set(params, client);

  for (const key of new Set(own.keys())) {
    params.delete(key);

    for (const value of own.getAll(key)) params.append(key, value);
  }

  set(params, request);

  return params;
}

function set(params: URLSearchParams, query: QueryParams | undefined): void {
  if (query === undefined) return;

  for (const [key, value] of Object.entries(query)) {
    params.delete(key);

    for (const v of Array.isArray(value) ? value : [value])
      if (v !== undefined && v !== null) params.append(key, String(v));
  }
}
