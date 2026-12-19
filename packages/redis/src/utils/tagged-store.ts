import type { CacheStore, TaggedCacheStore } from '../interfaces/cache-store.interface';
import { isTaggedStore } from './is-tagged-store';

/** The store, when it supports tags; otherwise throws, naming the store and what it lacks. */
export function taggedStore(store: CacheStore, where: string): TaggedCacheStore {
  if (isTaggedStore(store)) return store;

  throw new TypeError(
    `${where}: the cache store (${store.constructor.name}) does not support tags; ` +
      'a store with tags implements setTagged(), tagStamp() and invalidateTags() (MemoryStore and RedisStore do)',
  );
}
