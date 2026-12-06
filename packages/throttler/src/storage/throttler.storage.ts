import type { ThrottlerRecord } from '../interfaces/throttler-record.interface';

/**
 * Where hit counts live (Nest's ThrottlerStorage). A fixed window per key: the first hit
 * starts a window of `ttl` ms, later hits count against it until it ends. Return a plain
 * record when you can answer synchronously: routes then stay promise-free.
 */
export interface ThrottlerStorage {
  increment(key: string, ttl: number): ThrottlerRecord | Promise<ThrottlerRecord>;
}
/** Injection token for the store: `inject(ThrottlerStorage)`. */
export abstract class ThrottlerStorage {}
