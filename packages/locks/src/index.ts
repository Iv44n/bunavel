export { LocksModule } from './locks.module';
export type { LocksModuleOptions, LocksModuleAsyncOptions } from './interfaces';
export { Locks } from './locks';
export { LOCKS_OPTIONS } from './locks.constants';
export type { AcquireOptions, ResolvedLocksOptions } from './interfaces';
export { Lock } from './lock';
export type { LockContext, LocksLogger } from './interfaces';
export { OnOneInstance, WithoutOverlapping, LeaderElection } from './decorators';
export type { LockDecoratorOptions, LeaderHooks } from './interfaces';
export type { LeadershipLostReason } from './locks.types';
export { LocksError, LockNotAcquiredError, LockLostError, LockStoreTimeoutError } from './errors';
export type { LockLossCause } from './errors';
export { MemoryLockStore, memoryLockStore } from './stores/memory.store';
export type {
  LockStore,
  LockStoreFactory,
  LockAcquireResult,
  MemoryLockStoreOptions,
} from './interfaces';
export {
  PostgresLockStore,
  postgresLockStore,
  lockTableSql,
  createLockTable,
} from './stores/postgres.store';
export type { PostgresLockStoreOptions, PostgresLockStoreFactoryOptions } from './interfaces';
export { RedisLockStore, redisLockStore } from './stores/redis.store';
export type { RedisLockStoreOptions, RedisLockStoreFactoryOptions } from './interfaces';
export type { Duration } from './locks.types';
