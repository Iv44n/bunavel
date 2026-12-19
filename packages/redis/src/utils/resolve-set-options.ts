import type { CacheSetOptions } from '../interfaces/cache-set-options.interface';
import { assertTtl } from './assert-ttl';
import { checkTags } from './check-tags';

/** `set()`'s and `wrap()`'s TTL-or-options argument, checked: its TTL and its unique tags. */
export function resolveSetOptions(
  ttlOrOptions: number | CacheSetOptions | undefined,
  defaultTtl: number,
  where: string,
): { ttl: number; tags: string[] } {
  if (ttlOrOptions === undefined) return { ttl: defaultTtl, tags: [] };

  // Anything but an options object is a TTL and checked as one: a string or null throws a
  // RangeError, as it always has.
  if (typeof ttlOrOptions !== 'object' || ttlOrOptions === null) {
    assertTtl(ttlOrOptions, where);

    return { ttl: ttlOrOptions, tags: [] };
  }

  const ttl = ttlOrOptions.ttl ?? defaultTtl;

  assertTtl(ttl, where);

  return { ttl, tags: checkTags(ttlOrOptions.tags ?? [], where) };
}
