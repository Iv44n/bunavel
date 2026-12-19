import type { CacheTagKeys, TaggedCacheStore } from '../interfaces/cache-store.interface';
import type { Redis } from '../redis.constants';
import { TAG_INDEX_PREFIX } from '../redis.constants';
import { assertTtl } from '../utils/assert-ttl';
import { runScript } from '../utils/run-script';
import { DEL_TAGGED, INVALIDATE_TAGS, SET_TAGGED, TAG_VERSION_TTL_MS } from './redis-tag-scripts';

/** PX (milliseconds) so fractional TTLs work; EX only accepts whole seconds. 0 = no expiry. */
const toMs = (ttlSeconds: number) =>
  ttlSeconds > 0 ? Math.max(1, Math.ceil(ttlSeconds * 1000)) : 0;

/**
 * Store on a Redis connection, with tags (see redis-tag-scripts).
 *
 * Until it handles tags, it writes and deletes with plain SET and DEL: an app that never
 * uses tags needs no scripting (it works where EVAL is denied). From its first tagged write,
 * tag stamp or invalidation on, a write or delete goes through a script that also takes the
 * key out of its old tags. A plain write from a process that never used tags leaves the key
 * in the tags another process gave it: invalidating one of them deletes it, which is safe.
 */
export class RedisStore implements TaggedCacheStore {
  private tagsInUse = false;

  constructor(private readonly client: Redis) {}

  get(key: string) {
    return this.client.get(key);
  }
  async set(key: string, value: string, ttlSeconds: number) {
    assertTtl(ttlSeconds, 'RedisStore.set');

    if (this.tagsInUse) {
      await this.write(key, value, ttlSeconds, [], undefined);

      return;
    }

    const ms = toMs(ttlSeconds);

    if (ms > 0) await this.client.set(key, value, 'PX', ms);
    else await this.client.set(key, value);
  }
  async del(key: string) {
    if (!this.tagsInUse) return (await this.client.del(key)) > 0;

    return Number(await runScript(this.client, DEL_TAGGED, [key, TAG_INDEX_PREFIX + key], [])) > 0;
  }
  has(key: string) {
    return this.client.exists(key);
  }
  async setTagged(
    key: string,
    value: string,
    ttlSeconds: number,
    tags: readonly CacheTagKeys[],
    since?: string,
  ) {
    assertTtl(ttlSeconds, 'RedisStore.setTagged');
    this.tagsInUse = true;

    return this.write(key, value, ttlSeconds, tags, since);
  }
  async tagStamp(tags: readonly CacheTagKeys[]) {
    if (tags.length === 0) return '';

    this.tagsInUse = true;

    // MGET replies with an array; a missing key is null (see Bun's reply conversion).
    const tokens = await this.client.send(
      'MGET',
      tags.map((t) => t.version),
    );

    if (!Array.isArray(tokens)) throw new TypeError('RedisStore.tagStamp: MGET gave no array');

    // The same string SET_TAGGED builds: tokens joined with ',', '' for a tag never invalidated.
    return tokens.map((t: unknown) => (typeof t === 'string' ? t : '')).join(',');
  }
  async invalidateTags(tags: readonly CacheTagKeys[]) {
    if (tags.length === 0) return 0;

    this.tagsInUse = true;
    const keys = [...tags.map((t) => t.members), ...tags.map((t) => t.version)];
    const deleted = await runScript(this.client, INVALIDATE_TAGS, keys, [
      String(TAG_VERSION_TTL_MS),
      crypto.randomUUID(),
    ]);

    return Number(deleted);
  }

  private async write(
    key: string,
    value: string,
    ttlSeconds: number,
    tags: readonly CacheTagKeys[],
    since: string | undefined,
  ): Promise<boolean> {
    const keys = [
      key,
      TAG_INDEX_PREFIX + key,
      ...tags.map((t) => t.members),
      ...tags.map((t) => t.version),
    ];
    const stored = await runScript(this.client, SET_TAGGED, keys, [
      value,
      String(toMs(ttlSeconds)),
      since ?? '',
      since === undefined ? '0' : '1',
    ]);

    return stored === 1;
  }
}
