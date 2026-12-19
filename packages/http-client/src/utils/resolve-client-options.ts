import type { HttpClientOptions } from '../interfaces/http-client-options.interface';
import type { ResolvedClientOptions } from '../interfaces/resolved-client-options.interface';
import { checkHttpUrl } from './check-http-url';
import { mergeHeaders } from './merge-headers';
import { resolveRetryOptions } from './resolve-retry-options';
import { resolveTimeout } from './resolve-timeout';

/** A client's options, checked once, so a bad one fails where the client is made. */
export function resolveClientOptions(
  options: HttpClientOptions = {},
  name: string,
): ResolvedClientOptions {
  const what = `HttpClient(${name})`;

  if (typeof options !== 'object' || options === null)
    throw new TypeError(`${what}: options must be an object`);

  const baseUrl = options.baseUrl === undefined ? undefined : String(options.baseUrl);

  if (baseUrl !== undefined) {
    if (!URL.canParse(baseUrl))
      throw new TypeError(`${what}: baseUrl must be an absolute URL, got '${baseUrl}'`);

    const parsed = checkHttpUrl(new URL(baseUrl), `${what}: baseUrl`);

    if (parsed.search !== '' || parsed.hash !== '')
      throw new TypeError(
        `${what}: baseUrl can't have a query or a fragment (put default params in \`query\`)`,
      );
  }

  if (options.transport !== undefined && typeof options.transport !== 'function')
    throw new TypeError(`${what}: transport must be a function`);

  const interceptors = options.interceptors ?? [];

  if (!Array.isArray(interceptors)) throw new TypeError(`${what}: interceptors must be an array`);

  return {
    name,
    baseUrl,
    headers: mergeHeaders(undefined, options.headers),
    query: options.query,
    timeoutMs: resolveTimeout(options.timeout, `${what}: timeout`),
    retry: resolveRetryOptions(options.retry, `${what}: retry`),
    interceptors,
    throwOnStatus: options.throwOnStatus ?? true,
    cancelWithCall: options.cancelWithCall ?? true,
    transport: options.transport,
    fetchOptions: options.fetchOptions,
  };
}
