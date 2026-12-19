import type { HttpClientOptions } from '../interfaces/http-client-options.interface';
import { mergeHeaders } from './merge-headers';

/**
 * A named client's options over the default client's: headers and query merged by key, interceptors
 * of both (the default's first), anything else the named client sets replacing the default.
 */
export function mergeClientOptions(
  base: HttpClientOptions,
  own: HttpClientOptions,
): HttpClientOptions {
  return {
    ...base,
    ...own,
    headers: mergeHeaders(mergeHeaders(undefined, base.headers), own.headers),
    query: base.query || own.query ? { ...base.query, ...own.query } : undefined,
    interceptors: [...(base.interceptors ?? []), ...(own.interceptors ?? [])],
    fetchOptions:
      base.fetchOptions || own.fetchOptions
        ? { ...base.fetchOptions, ...own.fetchOptions }
        : undefined,
  };
}
