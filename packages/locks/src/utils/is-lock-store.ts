import type { LockStore, LockStoreFactory } from '../interfaces/lock-store.interface';

export function isLockStoreFactory(value: unknown): value is LockStoreFactory {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { create?: unknown }).create === 'function' &&
    typeof (value as { acquire?: unknown }).acquire !== 'function'
  );
}

export function isLockStore(value: unknown): value is LockStore {
  if (typeof value !== 'object' || value === null) return false;

  const v = value as Record<string, unknown>;

  return (
    typeof v.acquire === 'function' &&
    typeof v.renew === 'function' &&
    typeof v.release === 'function'
  );
}
