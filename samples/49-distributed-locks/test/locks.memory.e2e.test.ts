import { describe } from 'bun:test';
import { memoryLockStore } from 'bunavel/locks';
import { locksSuite } from './locks.suite';

// No service needed: two apps sharing one memoryLockStore() behave like two instances.
describe('two instances, memory store', () => {
  const store = memoryLockStore();

  locksSuite((instanceId) => ({ instanceId, store, exportEveryMs: 0 }));
});
