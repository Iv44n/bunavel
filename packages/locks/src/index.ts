export { LocksModule } from './locks.module';
export type { LocksModuleOptions, LocksModuleAsyncOptions } from './locks.module';
export { Locks, LOCKS_OPTIONS } from './locks';
export type { AcquireOptions, ResolvedLocksOptions } from './locks';
export { Lock } from './lock';
export type { LockContext, LocksLogger } from './lock';
export { OnOneInstance, WithoutOverlapping, LeaderElection } from './decorators';
export type { LockDecoratorOptions, LeaderHooks, LeadershipLostReason } from './decorators';
export { LocksError, LockNotAcquiredError, LockLostError, LockStoreTimeoutError } from './errors';
export type { LockLossCause } from './errors';
export { MemoryLockStore, memoryLockStore } from './store';
export type {
  LockStore,
  LockStoreFactory,
  LockAcquireResult,
  MemoryLockStoreOptions,
} from './store';
export { PostgresLockStore, postgresLockStore, lockTableSql, createLockTable } from './postgres';
export type { PostgresLockStoreOptions, PostgresLockStoreFactoryOptions } from './postgres';
export { RedisLockStore, redisLockStore } from './redis';
export type { RedisLockStoreOptions, RedisLockStoreFactoryOptions } from './redis';
export type { Duration } from './duration';
