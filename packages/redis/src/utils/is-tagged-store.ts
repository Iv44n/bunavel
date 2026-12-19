import type { CacheStore, TaggedCacheStore } from '../interfaces/cache-store.interface';

/** Whether the store supports tags (`setTagged`, `tagStamp` and `invalidateTags`). */
export function isTaggedStore(store: CacheStore): store is TaggedCacheStore {
  const s = store as Partial<TaggedCacheStore>;

  return (
    typeof s.setTagged === 'function' &&
    typeof s.tagStamp === 'function' &&
    typeof s.invalidateTags === 'function'
  );
}
