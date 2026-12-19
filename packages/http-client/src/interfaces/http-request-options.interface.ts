import type { BodyInit } from 'bun';
import type { StandardSchemaV1 } from '@bunavel/core';
import type {
  Duration,
  FetchOptions,
  HeadersInput,
  QueryParams,
  ResponseType,
  ThrowOnStatus,
} from '../http-client.types';
import type { HttpRetry } from './http-retry-options.interface';

/** One request's options; the client's own fill in what is left out. */
export interface HttpRequestOptions<S extends StandardSchemaV1 | undefined = undefined> {
  /** Merged by key over the client's query and the URL's own: a key here replaces theirs. */
  query?: QueryParams;
  /** Merged over the client's headers; `undefined` removes one. */
  headers?: HeadersInput;
  /** A body sent as JSON, with `content-type: application/json` unless one is set. */
  json?: unknown;
  /** A raw body: a string, FormData, URLSearchParams, a Blob, bytes or a stream. */
  body?: BodyInit | null;
  timeout?: Duration | false;
  retry?: HttpRetry;
  /**
   * Opts a request with a non-idempotent method (POST, PATCH) into retries: it must be safe
   * to send twice, e.g. it carries an idempotency key.
   */
  idempotent?: boolean;
  /** Aborts the request, retries and waits included. */
  signal?: AbortSignal;
  /** Validates the response data (any Standard Schema: Zod, Valibot, ArkType); `data` is its output. */
  schema?: S;
  responseType?: ResponseType;
  throwOnStatus?: ThrowOnStatus;
  cancelWithCall?: boolean;
  fetchOptions?: FetchOptions;
}
