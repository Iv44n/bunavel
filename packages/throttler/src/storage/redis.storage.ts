import type { RedisClient } from 'bun';
import type { RedisThrottlerStorageOptions } from '../interfaces/throttler-storage-options.interface';
import type { ThrottlerRecord } from '../interfaces/throttler-record.interface';
import type { ThrottlerStorage } from './throttler.storage';

// INCR and the expiry run atomically: two instances can't both start a window, and a key
// can't be left without a TTL (a crash between INCR and PEXPIRE would make it permanent).
const SCRIPT = `local hits = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) ttl = tonumber(ARGV[1]) end
return {hits, ttl}`;
const SHA = new Bun.CryptoHasher('sha1').update(SCRIPT).digest('hex');

/**
 * Counts shared by every instance, on Bun's native Redis client (`Bun.redis`, or the
 * client RedisModule provides). One round trip per limit: a Lua script does INCR and
 * PEXPIRE atomically, sent with EVALSHA (EVAL once if Redis hasn't cached the script).
 */
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly prefix: string;
  private readonly timeout: number;

  constructor(
    private readonly client: RedisClient,
    options: RedisThrottlerStorageOptions = {},
  ) {
    this.prefix = options.prefix ?? 'throttler:';
    this.timeout = options.timeout ?? 1000;

    if (typeof this.timeout !== 'number' || Number.isNaN(this.timeout) || this.timeout < 0) {
      throw new RangeError(
        `RedisThrottlerStorage: timeout must be a number of ms >= 0, got ${String(options.timeout)}`,
      );
    }
  }

  increment(key: string, ttl: number): Promise<ThrottlerRecord> {
    const ms = this.timeout;

    // 0 disables; so does anything setTimeout can't hold (it would fire at once).
    if (!(ms > 0 && ms <= 2 ** 31 - 1)) return this.run(key, ttl);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`RedisThrottlerStorage: no reply from Redis within ${ms}ms`)),
        ms,
      );
    });

    return Promise.race([this.run(key, ttl), timedOut]).finally(() => clearTimeout(timer));
  }

  private async run(key: string, ttl: number): Promise<ThrottlerRecord> {
    const args = ['1', this.prefix + key, String(Math.max(1, Math.ceil(ttl)))];
    let reply: unknown;

    try {
      reply = await this.client.send('EVALSHA', [SHA, ...args]);
    } catch (error) {
      if (!String((error as Error)?.message).startsWith('NOSCRIPT')) throw error;

      reply = await this.client.send('EVAL', [SCRIPT, ...args]);
    }

    if (!Array.isArray(reply) || typeof reply[0] !== 'number' || typeof reply[1] !== 'number') {
      throw new Error(`RedisThrottlerStorage: unexpected reply ${JSON.stringify(reply)}`);
    }

    return { totalHits: reply[0], timeToExpire: reply[1] };
  }
}
