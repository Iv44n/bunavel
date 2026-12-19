import type { StandardSchemaV1 } from '@bunavel/core';
import type { HttpMethod } from '../http-client.types';
import type { HttpRequestOptions } from '../interfaces/http-request-options.interface';
import type { PreparedRequest } from '../interfaces/prepared-request.interface';
import type { ResolvedClientOptions } from '../interfaces/resolved-client-options.interface';
import { buildUrl } from './build-url';
import { encodeBody } from './encode-body';
import { fetchTransport } from './fetch-transport';
import { isReplayableBody } from './is-replayable-body';
import { mergeHeaders } from './merge-headers';
import { outerSignal } from './outer-signal';
import { resolveRetryOptions } from './resolve-retry-options';
import { resolveTimeout } from './resolve-timeout';

const METHODS: ReadonlySet<string> = new Set([
  'GET',
  'HEAD',
  'OPTIONS',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'TRACE',
]);

/** The client's options and a request's merged into one request ready to send. */
export function prepareRequest(
  config: ResolvedClientOptions,
  method: HttpMethod,
  path: string | URL,
  options: HttpRequestOptions<StandardSchemaV1 | undefined>,
): PreparedRequest {
  const what = `HttpClient(${config.name})`;
  const verb = String(method).toUpperCase();

  if (!METHODS.has(verb)) throw new TypeError(`${what}: unknown method '${method}'`);

  const m = verb as HttpMethod;
  const headers = mergeHeaders(config.headers, options.headers);
  const responseType = options.responseType ?? 'auto';

  if (responseType === 'json' && !headers.has('accept')) headers.set('accept', 'application/json');

  const body = encodeBody(options, headers);

  if (body !== null && (m === 'GET' || m === 'HEAD'))
    throw new TypeError(`${what}: a ${m} request can't have a body`);

  let retry =
    options.retry === undefined
      ? config.retry
      : resolveRetryOptions(options.retry, `${what}: retry`);

  // A single-use body (a stream, an iterable) goes out once, and a method that isn't
  // retried stays one attempt.
  if (retry && (!isReplayableBody(body) || !(options.idempotent || retry.methods.has(m))))
    retry = undefined;

  return {
    client: config.name,
    method: m,
    url: buildUrl(config.baseUrl, path, config.query, options.query),
    headers,
    body,
    timeoutMs:
      options.timeout === undefined
        ? config.timeoutMs
        : resolveTimeout(options.timeout, `${what}: timeout`),
    retry,
    signal: outerSignal(options.signal, options.cancelWithCall ?? config.cancelWithCall),
    responseType,
    throwOnStatus: options.throwOnStatus ?? config.throwOnStatus,
    schema: options.schema,
    interceptors: config.interceptors,
    transport: config.transport ?? fetchTransport,
    fetchOptions:
      options.fetchOptions === undefined
        ? config.fetchOptions
        : { ...config.fetchOptions, ...options.fetchOptions },
  };
}
