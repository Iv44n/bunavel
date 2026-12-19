import type { HttpClientError } from '../errors/http-client.error';
import type { HttpMethod } from '../http-client.types';

/** @internal Retry options, checked and normalized. */
export interface ResolvedHttpRetry {
  attempts: number;
  /** ms to wait after `attempt` failed with `error` (backoff with jitter). */
  delay: (attempt: number, error: unknown) => number;
  methods: ReadonlySet<HttpMethod>;
  statuses: ReadonlySet<number>;
  retryIf: ((error: HttpClientError, attempt: number) => boolean) | undefined;
  maxRetryAfterMs: number;
}
