import type { FetchOptions, HttpTransport, QueryParams, ThrowOnStatus } from '../http-client.types';
import type { HttpClientInterceptor } from './http-client-interceptor.interface';
import type { ResolvedHttpRetry } from './resolved-http-retry.interface';

/** @internal A client's options, checked and normalized once. */
export interface ResolvedClientOptions {
  name: string;
  baseUrl: string | undefined;
  headers: Headers;
  query: QueryParams | undefined;
  timeoutMs: number | undefined;
  retry: ResolvedHttpRetry | undefined;
  interceptors: readonly HttpClientInterceptor[];
  throwOnStatus: ThrowOnStatus;
  cancelWithCall: boolean;
  transport: HttpTransport | undefined;
  fetchOptions: FetchOptions | undefined;
}
