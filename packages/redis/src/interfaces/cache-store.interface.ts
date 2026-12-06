/** Raw string storage behind `Cache`. TTL is in seconds (fractions allowed); 0 means no expiry. */
export interface CacheStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<boolean>;
  has(key: string): Promise<boolean>;
  /** Release timers owned by the store. */
  close?(): void;
}
