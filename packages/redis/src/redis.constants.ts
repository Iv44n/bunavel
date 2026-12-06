import type { RedisClient } from 'bun';

/**
 * Injection token AND type for the default connection: `inject(Redis)` returns
 * Bun's native Redis client.
 */
export interface Redis extends RedisClient {}
export abstract class Redis {}

/** Metadata key of the `@OnRedisMessage` listeners of a class. */
export const LISTENERS = Symbol.for('bunavel:redis-listeners');
