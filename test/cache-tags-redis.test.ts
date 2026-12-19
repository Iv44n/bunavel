import { afterAll, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Cache, RedisStore } from 'bunavel/redis';

const REDIS_URL = process.env.TEST_REDIS_URL;

if (process.env.TEST_REQUIRE_SERVICES && !REDIS_URL)
  throw new Error('TEST_REDIS_URL is required when TEST_REQUIRE_SERVICES is set');

const clients: RedisClient[] = [];

afterAll(() => {
  for (const c of clients) c.close();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!REDIS_URL)('cache tags on Redis: sorted sets and TTLs', () => {
  const setup = () => {
    const client = new RedisClient(REDIS_URL);
    const prefix = `bunavel-test:${crypto.randomUUID()}:`;

    clients.push(client);

    return { client, prefix, cache: new Cache(new RedisStore(client), 0, prefix) };
  };

  const pttl = (client: RedisClient, key: string) => client.send('PTTL', [key]);
  const members = (client: RedisClient, key: string) => client.send('ZRANGE', [key, '0', '-1']);

  test('a tag set lives as long as its longest-lived member', async () => {
    const { client, prefix, cache } = setup();
    const set = `${prefix}@tag:t`;

    await cache.set('short', 1, { ttl: 5, tags: ['t'] });
    expect(await pttl(client, set)).toBeGreaterThan(4000);
    expect(await pttl(client, set)).toBeLessThanOrEqual(5000);
    expect(await members(client, set)).toEqual([`${prefix}short`]);

    // A longer-lived member extends it; a shorter one leaves it.
    await cache.set('long', 1, { ttl: 60, tags: ['t'] });
    expect(await pttl(client, set)).toBeGreaterThan(50_000);
    await cache.set('shorter', 1, { ttl: 1, tags: ['t'] });
    expect(await pttl(client, set)).toBeGreaterThan(50_000);

    // A member without expiry makes it persistent.
    await cache.set('forever', 1, { tags: ['t'] });
    expect(await pttl(client, set)).toBe(-1);

    expect(await cache.invalidateTags(['t'])).toBe(4);
    expect(await client.exists(set)).toBe(false);
    // Nothing is left behind: no key's own tag list, and only the invalidation token.
    expect(await client.exists(`@tagk:${prefix}forever`)).toBe(false);
    expect(await pttl(client, `${prefix}@tagv:t`)).toBeGreaterThan(0);
  });

  test('expired members are dropped from a tag on its next write', async () => {
    const { client, prefix, cache } = setup();
    const set = `${prefix}@tag:t`;

    await cache.set('a', 1, { ttl: 0.05, tags: ['t'] });
    await cache.set('keep', 1, { ttl: 30, tags: ['t'] });
    await sleep(100);
    await cache.set('b', 1, { ttl: 30, tags: ['t'] });
    expect(((await members(client, set)) as string[]).sort()).toEqual([
      `${prefix}b`,
      `${prefix}keep`,
    ]);
  });

  test('a delete takes the key out of its tags', async () => {
    const { client, prefix, cache } = setup();

    await cache.set('a', 1, { ttl: 30, tags: ['t', 'u'] });
    expect(await cache.del('a')).toBe(true);
    expect(await client.exists(`${prefix}@tag:t`)).toBe(false);
    expect(await client.exists(`${prefix}@tag:u`)).toBe(false);
    expect(await client.exists(`@tagk:${prefix}a`)).toBe(false);
    expect(await cache.del('a')).toBe(false);
  });

  test('each invalidation leaves a new token, never a count that can repeat', async () => {
    const { client, prefix, cache } = setup();
    const version = `${prefix}@tagv:t`;

    await cache.invalidateTags(['t']);
    const first = await client.get(version);

    await client.del(version); // as if it had expired
    await cache.invalidateTags(['t']);
    const second = await client.get(version);

    expect(first).not.toBeNull();
    expect(second).not.toBe(first);
  });

  test('scripts run by hash, and are sent again after the server forgets them', async () => {
    const { client, cache } = setup();

    await cache.set('a', 1, { ttl: 30, tags: ['t'] });
    await client.send('SCRIPT', ['FLUSH']);
    await cache.set('b', 1, { ttl: 30, tags: ['t'] });
    expect(await cache.invalidateTags(['t'])).toBe(2);
  });
});
