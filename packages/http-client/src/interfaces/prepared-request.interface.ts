import type { BodyInit } from 'bun';
import type { StandardSchemaV1 } from '@bunavel/core';
import type {
  FetchOptions,
  HttpMethod,
  HttpTransport,
  ResponseType,
  ThrowOnStatus,
} from '../http-client.types';
import type { HttpClientInterceptor } from './http-client-interceptor.interface';
import type { ResolvedHttpRetry } from './resolved-http-retry.interface';

/** @internal A request with the client's options and its own merged, ready to send. */
export interface PreparedRequest {
  client: string;
  method: HttpMethod;
  url: URL;
  headers: Headers;
  body: BodyInit | null;
  timeoutMs: number | undefined;
  /** Undefined when the request gets one attempt (no retries, a method not retried, a stream body). */
  retry: ResolvedHttpRetry | undefined;
  /** The caller's signal and the current call's, combined; undefined when neither. */
  signal: AbortSignal | undefined;
  responseType: ResponseType;
  throwOnStatus: ThrowOnStatus;
  schema: StandardSchemaV1 | undefined;
  interceptors: readonly HttpClientInterceptor[];
  transport: HttpTransport;
  fetchOptions: FetchOptions | undefined;
}
