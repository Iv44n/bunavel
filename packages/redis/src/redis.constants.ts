import type { RedisClient } from 'bun';
import { InjectionToken } from '@bunavel/core';
import type { ResolvedHttpCacheOptions } from './interfaces/resolved-http-cache-options.interface';

/**
 * Injection token AND type for the default connection: `inject(Redis)` returns
 * Bun's native Redis client.
 */
export interface Redis extends RedisClient {}
export abstract class Redis {}

/** Metadata key of the `@OnRedisMessage` listeners of a class. */
export const LISTENERS = Symbol.for('bunavel:redis-listeners');

/** Where a tag's members and invalidation count live, after the cache's prefix. */
export const TAG_MEMBERS_PREFIX = '@tag:';
export const TAG_VERSION_PREFIX = '@tagv:';
/** Where RedisStore keeps the tags of a key K: '@tagk:' + K (K includes the cache's prefix). */
export const TAG_INDEX_PREFIX = '@tagk:';
/** Key prefixes Cache refuses: the stores keep tags there. */
export const RESERVED_KEY_PREFIXES = [TAG_MEMBERS_PREFIX, TAG_VERSION_PREFIX, TAG_INDEX_PREFIX];

/** `CacheInterceptor`'s resolved options (CacheModule's `http`). */
export const HTTP_CACHE_OPTIONS = new InjectionToken<ResolvedHttpCacheOptions>(
  'HTTP_CACHE_OPTIONS',
);

/** Route metadata of the route cache's decorators. */
export const CACHE_TTL = Symbol.for('bunavel:cache-ttl');
export const CACHE_KEY = Symbol.for('bunavel:cache-key');
export const CACHE_TAGS = Symbol.for('bunavel:cache-tags');
export const CACHE_VARY = Symbol.for('bunavel:cache-vary');
export const CACHE_AUTHORIZED = Symbol.for('bunavel:cache-authorized');
export const NO_CACHE = Symbol.for('bunavel:no-cache');

/** Response headers the route cache stores by default: they describe the content. */
export const CACHED_HEADERS = [
  'content-type',
  'content-language',
  'content-disposition',
  'content-encoding',
  'location',
  'etag',
  'last-modified',
  'cache-control',
  'expires',
  'vary',
  'link',
];

export const DEFAULT_HTTP_CACHE_MAX_BODY = 1024 * 1024;
/** The route cache's default TTL in seconds: request URLs are the client's to choose. */
export const DEFAULT_HTTP_CACHE_TTL = 60;
/** How long the route cache waits on the store before serving without it, in ms. */
export const DEFAULT_HTTP_CACHE_TIMEOUT = 150;
/** How long the route cache leaves a failed or stalled store alone, in ms. */
export const STORE_COOL_OFF_MS = 5_000;
/** How long a key whose response couldn't be cached skips the cache, in ms. */
export const UNCACHEABLE_FOR_MS = 10_000;
/** The most keys remembered as uncacheable at once. */
export const UNCACHEABLE_MAX_KEYS = 10_000;
