import type { HttpCacheOptions } from '../interfaces/http-cache-options.interface';
import type { ResolvedHttpCacheOptions } from '../interfaces/resolved-http-cache-options.interface';
import {
  CACHED_HEADERS,
  DEFAULT_HTTP_CACHE_MAX_BODY,
  DEFAULT_HTTP_CACHE_TIMEOUT,
  DEFAULT_HTTP_CACHE_TTL,
} from '../redis.constants';
import { assertTtl } from './assert-ttl';

/** Never stored, even when asked for: they belong to one client, or describe one transfer. */
const NEVER_STORED = new Set(['set-cookie', 'content-length', 'transfer-encoding', 'connection']);

/** CacheModule's `http` options, checked, with the defaults applied. */
export function resolveHttpCacheOptions(options: HttpCacheOptions = {}): ResolvedHttpCacheOptions {
  const {
    header = 'X-Cache',
    maxBodySize = DEFAULT_HTTP_CACHE_MAX_BODY,
    ttl = DEFAULT_HTTP_CACHE_TTL,
    timeout = DEFAULT_HTTP_CACHE_TIMEOUT,
  } = options;

  assertTtl(ttl, 'CacheModule http.ttl');

  if (!(Number.isFinite(timeout) && timeout >= 0))
    throw new RangeError(
      `CacheModule http.timeout must be a finite number of ms >= 0, got ${timeout}`,
    );

  if (header !== false && (typeof header !== 'string' || header === ''))
    throw new TypeError(`CacheModule http.header must be a header name or false, got ${header}`);

  if (!(Number.isFinite(maxBodySize) && maxBodySize >= 0))
    throw new RangeError(
      `CacheModule http.maxBodySize must be a finite number of bytes >= 0, got ${maxBodySize}`,
    );

  const headers = new Set(CACHED_HEADERS);

  for (const name of options.headers ?? []) {
    const lower = name.toLowerCase();

    if (NEVER_STORED.has(lower))
      throw new TypeError(`CacheModule http.headers: ${name} is never stored`);

    headers.add(lower);
  }

  return { header, headers, maxBodySize, ttl, timeout };
}
