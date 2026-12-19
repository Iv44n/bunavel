import type {
  Duration,
  FetchOptions,
  HeadersInput,
  HttpTransport,
  QueryParams,
  ThrowOnStatus,
} from '../http-client.types';
import type { HttpClientInterceptor } from './http-client-interceptor.interface';
import type { HttpRetry } from './http-retry-options.interface';

/** One client's settings. Every request can override them. */
export interface HttpClientOptions {
  /** Prefix of relative request URLs: `'https://api.stripe.com/v1'`. */
  baseUrl?: string | URL;
  /** Sent with every request; a request's own headers win. */
  headers?: HeadersInput;
  /** Default query params; a request (or its URL) with the same key replaces the value. */
  query?: QueryParams;
  /** Limit on each attempt, the response body included. Default `'30s'`; `false` for none. */
  timeout?: Duration | false;
  /** Retries; off by default. See HttpRetryOptions. */
  retry?: HttpRetry;
  /** Hooks around every request: auth headers, logging, metrics. */
  interceptors?: readonly HttpClientInterceptor[];
  /** Whether a non-2xx response throws an HttpStatusError. Default `true`. */
  throwOnStatus?: ThrowOnStatus;
  /**
   * Whether a request made while a call (an HTTP request, a message) is handled stops when
   * that call aborts: the client went away, a deadline passed. Default `true`. Work that
   * must outlive the call runs in `runOutsideCall()` or sets this to `false`.
   */
  cancelWithCall?: boolean;
  /** What sends requests. Default: the global `fetch`, looked up on every request. */
  transport?: HttpTransport;
  /** Bun's fetch options for every request: `tls`, `proxy`, `unix`, `redirect`, `keepalive`... */
  fetchOptions?: FetchOptions;
}
