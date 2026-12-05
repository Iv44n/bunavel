import { redis as defaultRedis, type RedisClient } from 'bun';
import { RedisModule } from '@bunavel/redis';
import type { LockAcquireResult, LockStore, LockStoreFactory } from './store';

// KEYS[1] lock key, KEYS[2] fencing counter; ARGV[1] owner, ARGV[2] ttl ms.
// SET NX PX and INCR run as one script, so a token is issued only with the lease.
const ACQUIRE = `if redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) then
  return redis.call('INCR', KEYS[2])
end
return 0`;

// Owner-checked: a holder whose lease expired (and was taken) can't touch the new one.
const RENEW = `if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0`;

const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

type Script = { source: string; sha: string };
const script = (source: string): Script => ({
  source,
  sha: new Bun.CryptoHasher('sha1').update(source).digest('hex'),
});
const SCRIPTS = { acquire: script(ACQUIRE), renew: script(RENEW), release: script(RELEASE) };

export interface RedisLockStoreOptions {
  /**
   * Prepended to every key: locks are `<prefix>lock:<key>`, the fencing counter is
   * `<prefix>fencing-token`. Default `'bunavel:locks:'`.
   */
  prefix?: string;
}

/**
 * Leases in Redis, on Bun's native client. Each operation is one Lua script sent with
 * EVALSHA (EVAL once if Redis hasn't cached it), so it is atomic, and expiry runs on the
 * Redis server's clock. Fencing tokens come from one counter (INCR) shared by every key.
 *
 * Caveats (as with any single-Redis lock): if Redis loses writes, two holders can coexist and
 * tokens can repeat. That happens on a failover to a replica that hadn't received the latest
 * writes (replication is asynchronous), or on a restart without persistence. Run Redis with
 * AOF (`appendfsync everysec` or `always`) and `maxmemory-policy noeviction` (an evicted
 * counter restarts at 1). Where a lost lease would corrupt data, check the fencing token
 * where you write, or use the Postgres store.
 */
export class RedisLockStore implements LockStore {
  private readonly prefix: string;

  constructor(
    private readonly client: RedisClient,
    options: RedisLockStoreOptions = {},
  ) {
    this.prefix = options.prefix ?? 'bunavel:locks:';
    if (typeof this.prefix !== 'string')
      throw new TypeError(`redisLockStore: prefix must be a string, got ${String(options.prefix)}`);
  }

  /** Boot check (LocksModule runs it in onModuleInit): PING, so a bad URL fails boot. */
  async init(): Promise<void> {
    const reply = await this.client.send('PING', []);
    if (reply !== 'PONG') throw new Error(`redisLockStore: PING answered ${JSON.stringify(reply)}`);
  }

  async acquire(key: string, owner: string, ttl: number): Promise<LockAcquireResult> {
    const reply = await this.run(
      SCRIPTS.acquire,
      [this.lockKey(key), this.prefix + 'fencing-token'],
      [owner, String(Math.max(1, Math.ceil(ttl)))],
    );
    const token = Number(reply);
    if (!Number.isSafeInteger(token) || token < 0)
      throw new Error(`redisLockStore: unexpected reply ${JSON.stringify(reply)}`);
    return token === 0 ? { acquired: false } : { acquired: true, fencingToken: token };
  }

  async renew(key: string, owner: string, ttl: number): Promise<boolean> {
    const reply = await this.run(
      SCRIPTS.renew,
      [this.lockKey(key)],
      [owner, String(Math.max(1, Math.ceil(ttl)))],
    );
    return Number(reply) === 1;
  }

  async release(key: string, owner: string): Promise<boolean> {
    return Number(await this.run(SCRIPTS.release, [this.lockKey(key)], [owner])) === 1;
  }

  private lockKey(key: string): string {
    return `${this.prefix}lock:${key}`;
  }

  private async run(s: Script, keys: string[], args: string[]): Promise<unknown> {
    const params = [String(keys.length), ...keys, ...args];
    try {
      return await this.client.send('EVALSHA', [s.sha, ...params]);
    } catch (error) {
      if (!String((error as Error)?.message).startsWith('NOSCRIPT')) throw error;
      return this.client.send('EVAL', [s.source, ...params]);
    }
  }
}

export interface RedisLockStoreFactoryOptions extends RedisLockStoreOptions {
  /** A Bun Redis client to use. Default: RedisModule's connection, else Bun's default `redis`. */
  client?: RedisClient;
  /** A named RedisModule connection (`RedisModule.forRoot({ name })`). */
  connection?: string;
}

/**
 * The Redis store for `LocksModule.forRoot({ store })`. Uses RedisModule's connection
 * (`connection` picks a named one), else Bun's default `redis` client (`REDIS_URL`).
 */
export function redisLockStore(options: RedisLockStoreFactoryOptions = {}): LockStoreFactory {
  const { client, connection, ...storeOptions } = options;
  return {
    kind: 'redis',
    create(resolve) {
      const c = client ?? resolve(RedisModule.token(connection));
      if (!c && connection !== undefined)
        throw new Error(
          `redisLockStore: no RedisModule connection named "${connection}"; register it with RedisModule.forRoot({ name: '${connection}', ... })`,
        );
      return new RedisLockStore(c ?? defaultRedis, storeOptions);
    },
  };
}
