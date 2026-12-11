import { inject, type Token } from '@bunavel/core';
import type { LockStore, LockStoreFactory } from '../interfaces/lock-store.interface';
import { isLockStore, isLockStoreFactory } from '../utils/is-lock-store';
import { MemoryLockStore } from './memory.store';

export function createStore(option: LockStore | LockStoreFactory | undefined): LockStore {
  if (option === undefined) return new MemoryLockStore();

  if (isLockStoreFactory(option)) {
    const store = option.create(<T>(token: Token<T>) => inject(token, { optional: true }));

    if (!isLockStore(store))
      throw new Error(`LocksModule: the ${option.kind} store factory did not return a LockStore`);

    return store;
  }

  return option;
}
