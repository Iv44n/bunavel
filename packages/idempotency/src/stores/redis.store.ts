import { redis as defaultRedis, type RedisClient } from 'bun';
import { RedisModule } from '@bunavel/redis';
import type {
  ClaimResult,
  IdempotencyRecord,
  IdempotencyStore,
  IdempotencyStoreFactory,
  StoredResponse,
} from '../interfaces/store.interface';

// KEYS[1] the key; ARGV[1] the pending value this claim wrote. Owner-checked: a claim whose
// lock expired (and was taken over) can't touch its successor.
const COMPLETE = `if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])
  return 1
end
return 0`;
const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`;
const RENEW = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
return 0`;

type Script = { source: string; sha: string };
const script = (source: string): Script => ({
  source,
  sha: new Bun.CryptoHasher('sha1').update(source).digest('hex'),
});
const SCRIPTS = { complete: script(COMPLETE), release: script(RELEASE), renew: script(RENEW) };

export interface RedisIdempotencyStoreOptions {
  /** Key prefix. Default `'bunavel:idempotency:'`. */
  prefix?: string;
}

export interface RedisIdempotencyStoreFactoryOptions extends RedisIdempotencyStoreOptions {
  /** A client of your own. Default: RedisModule's connection, else Bun's `redis` (`REDIS_URL`). */
  client?: RedisClient;
  /** A named RedisModule connection. */
  connection?: string;
}

/**
 * Keys in Redis, on Bun's native client. A claim is `SET key pending NX PX lockTimeout`: one
 * round trip, atomic, expiring on the Redis server's clock, so a crashed instance's claim
 * frees itself. Completing, releasing and renewing are owner-checked Lua scripts (EVALSHA).
 * A finished response is kept as JSON (the body in base64) for `ttl`.
 */
export class RedisIdempotencyStore implements IdempotencyStore {
  private readonly prefix: string;

  constructor(
    private readonly client: RedisClient,
    options: RedisIdempotencyStoreOptions = {},
  ) {
    this.prefix = options.prefix ?? 'bunavel:idempotency:';

    if (typeof this.prefix !== 'string')
      throw new TypeError(`redisStore: prefix must be a string, got ${String(options.prefix)}`);
  }

  /** Boot check: PING, so a bad URL fails the boot rather than the first request. */
  async init(): Promise<void> {
    const reply = await this.client.send('PING', []);

    if (reply !== 'PONG') throw new Error(`redisStore: PING answered ${JSON.stringify(reply)}`);
  }

  async claim(key: string, fingerprint: string, lockMs: number): Promise<ClaimResult> {
    const k = this.prefix + key;

    for (let attempt = 0; attempt < 5; attempt++) {
      const token = crypto.randomUUID();
      const set = await this.client.send('SET', [
        k,
        pendingValue(token, fingerprint),
        'NX',
        'PX',
        String(Math.max(1, Math.ceil(lockMs))),
      ]);

      if (set === 'OK') return { claimed: true, token };

      const record = parse(await this.client.get(k));

      // Gone between the two calls (expired, released): try again.
      if (record) return { claimed: false, record };
    }

    throw new Error('redisStore: the key kept changing while it was claimed');
  }

  async get(key: string): Promise<IdempotencyRecord | undefined> {
    return parse(await this.client.get(this.prefix + key));
  }

  async complete(
    key: string,
    token: string,
    response: StoredResponse,
    ttl: number,
  ): Promise<boolean> {
    const pending = await this.client.get(this.prefix + key);
    const fingerprint = pending?.startsWith(`p\n${token}\n`)
      ? pending.slice(token.length + 3)
      : undefined;

    if (fingerprint === undefined) return false;

    const done = `d${JSON.stringify({
      f: fingerprint,
      s: response.status,
      t: response.statusText || undefined,
      h: response.headers,
      b: Buffer.from(response.body).toString('base64'),
    })}`;
    const reply = await this.run(
      SCRIPTS.complete,
      [this.prefix + key],
      [pending!, done, String(Math.max(1, Math.ceil(ttl)))],
    );

    return Number(reply) === 1;
  }

  async release(key: string, token: string): Promise<boolean> {
    const pending = await this.client.get(this.prefix + key);

    if (!pending?.startsWith(`p\n${token}\n`)) return false;

    return Number(await this.run(SCRIPTS.release, [this.prefix + key], [pending])) === 1;
  }

  async renew(key: string, token: string, lockMs: number): Promise<boolean> {
    const pending = await this.client.get(this.prefix + key);

    if (!pending?.startsWith(`p\n${token}\n`)) return false;

    const ms = String(Math.max(1, Math.ceil(lockMs)));

    return Number(await this.run(SCRIPTS.renew, [this.prefix + key], [pending, ms])) === 1;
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

const pendingValue = (token: string, fingerprint: string): string => `p\n${token}\n${fingerprint}`;

function parse(value: string | null): IdempotencyRecord | undefined {
  if (value === null) return undefined;

  if (value.startsWith('p\n')) {
    const nl = value.indexOf('\n', 2);

    return { state: 'pending', fingerprint: value.slice(nl + 1) };
  }

  if (value.startsWith('d')) {
    const o = JSON.parse(value.slice(1)) as {
      f: string;
      s: number;
      t?: string;
      h: Array<[string, string]>;
      b: string;
    };

    return {
      state: 'done',
      fingerprint: o.f,
      response: {
        status: o.s,
        ...(o.t ? { statusText: o.t } : {}),
        headers: o.h,
        body: new Uint8Array(Buffer.from(o.b, 'base64')),
      },
    };
  }

  throw new Error('redisStore: unexpected value under an idempotency key');
}

/**
 * The Redis store for `IdempotencyModule.forRoot({ store })`. Uses RedisModule's connection
 * (`connection` picks a named one), else Bun's default `redis` client (`REDIS_URL`).
 */
export function redisStore(
  options: RedisIdempotencyStoreFactoryOptions = {},
): IdempotencyStoreFactory {
  const { client, connection, ...storeOptions } = options;

  return {
    kind: 'redis',
    create(resolve) {
      const c = client ?? resolve(RedisModule.token(connection));

      if (!c && connection !== undefined)
        throw new Error(
          `redisStore: no RedisModule connection named "${connection}"; register it with RedisModule.forRoot({ name: '${connection}', ... })`,
        );

      return new RedisIdempotencyStore(c ?? defaultRedis, storeOptions);
    },
  };
}
