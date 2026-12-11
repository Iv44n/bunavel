import { redis as defaultRedis, type RedisClient } from 'bun';
import { RedisModule } from '@bunavel/redis';
import type {
  SessionRecord,
  SessionStore,
  SessionStoreFactory,
} from '../interfaces/store.interface';
import { hashId } from '../utils/session-id';

// A session is a hash: d = the record without lastSeen (JSON), s = lastSeen. KEYS[1] the key.
const CREATE = `redis.call('DEL', KEYS[1])
redis.call('HSET', KEYS[1], 'd', ARGV[1], 's', ARGV[2])
return redis.call('PEXPIRE', KEYS[1], ARGV[3])`;
// Only an existing session: one logged out meanwhile stays gone.
const UPDATE = `if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
redis.call('HSET', KEYS[1], 'd', ARGV[1], 's', ARGV[2])
return redis.call('PEXPIRE', KEYS[1], ARGV[3])`;
const TOUCH = `if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
redis.call('HSET', KEYS[1], 's', ARGV[1])
return redis.call('PEXPIRE', KEYS[1], ARGV[2])`;

type Script = { source: string; sha: string };
const script = (source: string): Script => ({
  source,
  sha: new Bun.CryptoHasher('sha1').update(source).digest('hex'),
});
const SCRIPTS = { create: script(CREATE), update: script(UPDATE), touch: script(TOUCH) };

export interface RedisSessionStoreOptions {
  /** Key prefix. Default `'bunavel:session:'`. */
  prefix?: string;
}

export interface RedisSessionStoreFactoryOptions extends RedisSessionStoreOptions {
  /** A client of your own. Default: RedisModule's connection, else Bun's `redis` (`REDIS_URL`). */
  client?: RedisClient;
  /** A named RedisModule connection. */
  connection?: string;
}

const ms = (ttl: number): string => String(Math.max(1, Math.ceil(ttl)));

/**
 * Sessions in Redis, on Bun's native client: a hash per session (the record, and lastSeen
 * apart, so a touch never rewrites the data), expiring on the Redis server's clock. One
 * `HMGET` to load; saving, updating and touching are Lua scripts (EVALSHA), and updating or
 * touching a session that no longer exists does nothing. Keys are a SHA-256 of the session id
 * under `prefix`.
 */
export class RedisSessionStore implements SessionStore {
  private readonly prefix: string;

  constructor(
    private readonly client: RedisClient,
    options: RedisSessionStoreOptions = {},
  ) {
    this.prefix = options.prefix ?? 'bunavel:session:';

    if (typeof this.prefix !== 'string')
      throw new TypeError(`redisStore: prefix must be a string, got ${String(options.prefix)}`);
  }

  /** Boot check: PING, so a bad URL fails the boot rather than the first request. */
  async init(): Promise<void> {
    const reply = await this.client.send('PING', []);

    if (reply !== 'PONG') throw new Error(`redisStore: PING answered ${JSON.stringify(reply)}`);
  }

  async get(id: string): Promise<SessionRecord | undefined> {
    const reply = (await this.client.send('HMGET', [this.key(id), 'd', 's'])) as Array<
      string | null
    >;
    const [d, s] = reply ?? [];

    if (typeof d !== 'string') return undefined;

    return { ...(JSON.parse(d) as Omit<SessionRecord, 'lastSeen'>), lastSeen: Number(s) };
  }

  async create(id: string, record: SessionRecord, ttl: number): Promise<void> {
    const { lastSeen, ...rest } = record;

    await this.run(SCRIPTS.create, this.key(id), [JSON.stringify(rest), String(lastSeen), ms(ttl)]);
  }

  /** Writes the session whether or not it exists (the same as create()). */
  set(id: string, record: SessionRecord, ttl: number): Promise<void> {
    return this.create(id, record, ttl);
  }

  async update(id: string, record: SessionRecord, ttl: number): Promise<boolean> {
    const { lastSeen, ...rest } = record;
    const reply = await this.run(SCRIPTS.update, this.key(id), [
      JSON.stringify(rest),
      String(lastSeen),
      ms(ttl),
    ]);

    return Number(reply) === 1;
  }

  async touch(id: string, lastSeen: number, ttl: number): Promise<boolean> {
    const reply = await this.run(SCRIPTS.touch, this.key(id), [String(lastSeen), ms(ttl)]);

    return Number(reply) === 1;
  }

  async destroy(id: string): Promise<void> {
    await this.client.del(this.key(id));
  }

  private key(id: string): string {
    return this.prefix + hashId(id);
  }

  private async run(s: Script, key: string, args: string[]): Promise<unknown> {
    try {
      return await this.client.send('EVALSHA', [s.sha, '1', key, ...args]);
    } catch (error) {
      if (!String((error as Error)?.message).startsWith('NOSCRIPT')) throw error;

      return this.client.send('EVAL', [s.source, '1', key, ...args]);
    }
  }
}

/**
 * The Redis store for `SessionModule.forRoot({ store })`. Uses RedisModule's connection
 * (`connection` picks a named one), else Bun's default `redis` client (`REDIS_URL`).
 */
export function redisStore(options: RedisSessionStoreFactoryOptions = {}): SessionStoreFactory {
  const { client, connection, ...storeOptions } = options;

  return {
    kind: 'redis',
    create(resolve) {
      const c = client ?? resolve(RedisModule.token(connection));

      if (!c && connection !== undefined)
        throw new Error(
          `redisStore: no RedisModule connection named "${connection}"; register it with RedisModule.forRoot({ name: '${connection}', ... })`,
        );

      return new RedisSessionStore(c ?? defaultRedis, storeOptions);
    },
  };
}
