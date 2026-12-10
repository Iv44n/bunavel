import { InjectionToken } from '@bunavel/core';
import type { ResolvedIdempotencyOptions } from './interfaces/resolved-options.interface';

/** The module's resolved options. */
export const IDEMPOTENCY_OPTIONS = new InjectionToken<ResolvedIdempotencyOptions>(
  'IDEMPOTENCY_OPTIONS',
);

/** Route metadata set by `@Idempotent()`. */
export const IDEMPOTENT = Symbol.for('bunavel:idempotent');

/** The header a replayed response carries. */
export const REPLAYED_HEADER = 'idempotent-replayed';

export const DEFAULT_TTL = 24 * 60 * 60 * 1000;
export const DEFAULT_LOCK_TIMEOUT = 60_000;
export const DEFAULT_MAX_BODY = 1024 * 1024;
export const DEFAULT_METHODS = ['POST', 'PATCH'];

/** Response headers stored by default (others with the `headers` option). */
export const STORED_HEADERS = [
  'content-type',
  'content-language',
  'content-disposition',
  'location',
  'etag',
  'last-modified',
  'cache-control',
  'retry-after',
];

/** Never stored: they describe this transfer, or belong to one client's session. */
export const NEVER_STORED = new Set([
  'set-cookie',
  'content-length',
  'content-encoding',
  'transfer-encoding',
  'connection',
  'vary',
  'date',
]);
