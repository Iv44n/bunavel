import { InjectionToken } from '@bunavel/core';
import type { HttpClientModuleOptions } from './interfaces/http-client-module-options.interface';
import type { HttpMethod } from './http-client.types';

/** The module's options, as given to forRoot() or returned by forRootAsync()'s factory. */
export const HTTP_CLIENT_OPTIONS = new InjectionToken<HttpClientModuleOptions>(
  'HTTP_CLIENT_OPTIONS',
);

/** The name of the client `inject(HttpClient)` and `@InjectHttpClient()` give. */
export const DEFAULT_CLIENT = 'default';

/** Methods safe to send twice: the only ones retried unless a request opts in. */
export const IDEMPOTENT_METHODS: readonly HttpMethod[] = [
  'GET',
  'HEAD',
  'OPTIONS',
  'PUT',
  'DELETE',
  'TRACE',
];

/** Statuses that mean "try again later": timeouts, rate limits and gateway failures. */
export const RETRY_STATUSES: readonly number[] = [408, 429, 500, 502, 503, 504];

/** Attempts in all, the first included, when retries are turned on without a number. */
export const DEFAULT_ATTEMPTS = 3;

/** Longest `Retry-After` to wait for, by default. A longer one ends the retries. */
export const DEFAULT_MAX_RETRY_AFTER = '60s';

/** Statuses whose responses have no body. */
export const NO_BODY_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);
