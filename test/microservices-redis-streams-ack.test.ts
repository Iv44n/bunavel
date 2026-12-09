/**
 * How Redis streams' entries are acked: with XACKDEL on Redis 8.2+ (TEST_REDIS8_URL), so a
 * handled entry leaves the stream, and with XACK before (TEST_REDIS_URL, if it is older),
 * where the cap trims it later; and idle consumers dropped from their group.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  MessagePattern,
  Transport,
  type ClientOptions,
  type MicroserviceOptions,
} from 'bunavel/microservices';
import { StreamsReclaimer } from '../packages/microservices/src/transports/redis/streams/streams-reclaim';
import {
  hasAckDel,
  streamsConfig,
} from '../packages/microservices/src/transports/redis/streams/streams-keys';
import { captureLogs } from './fixtures/microservices-helpers';

const REDIS_URL = process.env.TEST_REDIS_URL;
const REDIS8_URL = process.env.TEST_REDIS8_URL;

const opened: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  for (const item of opened.splice(0).reverse()) await item.close().catch(() => {});
});

const unique = () => `a${crypto.randomUUID().slice(0, 8)}`;

function redis(url: string): RedisClient {
  const client = new RedisClient(url);
  opened.push({ close: async () => client.close() });
  return client;
}

for (const [label, url] of [
  ['the Redis of TEST_REDIS_URL', REDIS_URL],
  ['Redis 8 (TEST_REDIS8_URL)', REDIS8_URL],
] as const)
  describe.skipIf(!url)(`acking stream entries on ${label}`, () => {
    test('a handled request is acked: deleted too where Redis has XACKDEL', async () => {
      const n = unique();
      const pattern = `${n}.echo`;
      @Controller()
      class Echo {
        @MessagePattern(pattern)
        echo(data: unknown) {
          return { echoed: data };
        }
      }
      @Module({ controllers: [Echo] })
      class EchoModule {}
      const streams = { prefix: `bvtest:${n}`, block: 100 };
      const app = await Bunavel.createMicroservice(EchoModule, {
        transport: Transport.REDIS,
        wire: 'native',
        options: { url, streams },
      } as MicroserviceOptions);
      app.logger = captureLogs().logger;
      opened.push(app);
      await app.listen();
      const client = createClient({
        transport: Transport.REDIS,
        wire: 'native',
        options: { url, streams },
      } as ClientOptions);
      opened.push(client);
      expect(await client.send(pattern, 1)).toEqual({ echoed: 1 });
      const raw = redis(url!);
      const key = `bvtest:${n}:{${pattern}}:in`;
      await Bun.sleep(100);
      const ackDel = await hasAckDel(raw);
      expect(Number(await raw.send('XLEN', [key]))).toBe(ackDel ? 0 : 1);
      expect(((await raw.send('XPENDING', [key, 'bunavel'])) as [number])[0]).toBe(0);
    });
  });

describe.skipIf(!REDIS8_URL)('Redis 8', () => {
  test('has XACKDEL', async () => {
    expect(await hasAckDel(redis(REDIS8_URL!))).toBe(true);
  });
});

describe.skipIf(!REDIS_URL)('idle consumers', () => {
  test('one idle past the threshold with nothing pending is dropped; a busy one is kept', async () => {
    const n = unique();
    const key = `bvtest:${n}:{${n}.echo}:in`;
    const raw = redis(REDIS_URL!);
    await raw.send('XGROUP', ['CREATE', key, 'bunavel', '$', 'MKSTREAM']);
    // A consumer that read nothing, then one that holds an entry pending.
    await raw.send('XREADGROUP', ['GROUP', 'bunavel', 'ghost', 'COUNT', '1', 'STREAMS', key, '>']);
    await raw.send('XADD', [key, '*', 'v', '1']);
    await raw.send('XREADGROUP', ['GROUP', 'bunavel', 'busy', 'COUNT', '1', 'STREAMS', key, '>']);
    await Bun.sleep(50);
    const reclaimer = new StreamsReclaimer(
      () => raw,
      // Nothing is pending long enough to be claimed.
      { ...streamsConfig({ prefix: `bvtest:${n}` }), claimIdle: 60_000 },
      'me',
      [{ key, route: `${n}.echo` }],
      captureLogs().logger,
      () => {},
      false,
      20,
    );
    await reclaimer.pass();
    const consumers = (await raw.send('XINFO', ['CONSUMERS', key, 'bunavel'])) as Array<{
      name: string;
    }>;
    // `me` is the reclaimer's own (its XAUTOCLAIM made it), never dropped.
    expect(consumers.map((c) => c.name).sort()).toEqual(['busy', 'me']);
  });
});
