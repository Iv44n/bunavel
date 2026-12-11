/**
 * Redis streams (TEST_REDIS_URL): streamed replies paced and cancelled through each server's
 * control channel, the check a client makes before a pattern's first request, and a pub/sub
 * request a streams server notices.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  MessagePattern,
  Transport,
  type ClientOptions,
  type MicroserviceOptions,
  type RedisStreamsOptions,
} from 'bunavel/microservices';
import { captureLogs, until } from './fixtures/microservices-helpers';
import { checkRoute } from '../packages/microservices/src/transports/redis/streams/streams-check';

const REDIS_URL = process.env.TEST_REDIS_URL;

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const item of opened.splice(0).reverse()) await item.close().catch(() => {});
});

let produced = 0;

function names() {
  const n = `p${crypto.randomUUID().slice(0, 8)}`;

  return { count: `${n}.count`, prefix: `bvtest:${n}` };
}

function module(n: ReturnType<typeof names>) {
  @Controller()
  class Pacing {
    @MessagePattern(n.count)
    async *count(total: number) {
      for (let i = 0; i < total; i++) {
        produced++;
        yield i;
      }
    }
  }
  @Module({ controllers: [Pacing] })
  class PacingModule {}

  return PacingModule;
}

async function server(n: ReturnType<typeof names>, streams: RedisStreamsOptions | false = {}) {
  const app = await Bunavel.createMicroservice(module(n), {
    transport: Transport.REDIS,
    wire: streams === false ? 'nest' : 'native',
    options: {
      url: REDIS_URL,
      ...(streams === false ? {} : { streams: { prefix: n.prefix, block: 100, ...streams } }),
    },
  } as MicroserviceOptions);
  const logs = captureLogs();

  app.logger = logs.logger;
  opened.push(app);
  await app.listen();

  return { app, logs };
}

function client(n: ReturnType<typeof names>, streams = true, timeout = 5000) {
  const proxy = createClient({
    transport: Transport.REDIS,
    wire: streams ? 'native' : 'nest',
    options: { url: REDIS_URL, ...(streams ? { streams: { prefix: n.prefix } } : {}) },
    timeout,
  } as ClientOptions);

  opened.push(proxy);

  return proxy;
}

describe.skipIf(!REDIS_URL)('Redis streams: pacing and the first request', () => {
  test('a streamed reply is paced by its client', async () => {
    const n = names();

    await server(n);
    produced = 0;
    const items = client(n).send<number>(n.count, 50, { credit: 2 })[Symbol.asyncIterator]();

    expect((await items.next()).value).toBe(0);
    await Bun.sleep(1300);
    expect(produced).toBeLessThanOrEqual(4);
    const rest: number[] = [];

    for (let next = await items.next(); !next.done; next = await items.next())
      rest.push(next.value);

    expect(rest).toEqual(Array.from({ length: 49 }, (_, i) => i + 1));
  });

  test('breaking out of a stream stops its source', async () => {
    const n = names();

    await server(n);
    produced = 0;

    for await (const i of client(n).send<number>(n.count, 1000, { credit: 2 })) if (i === 1) break;

    // Past the second a stream with no word from its client would go on unpaced.
    await Bun.sleep(1500);
    expect(produced).toBeLessThanOrEqual(4);
  });

  test('a pattern no group reads fails at once', async () => {
    const n = names();
    const began = Date.now();

    await expect(Promise.resolve(client(n).send(n.count, 1))).rejects.toThrow(
      `REDIS: no server reads the stream of "${n.count}"`,
    );
    expect(Date.now() - began).toBeLessThan(1000);
  });

  test('one only a pub/sub server listens on says so', async () => {
    const n = names();

    await server(n, false);
    await expect(Promise.resolve(client(n).send(n.count, 1))).rejects.toThrow(
      "a server listens on its pub/sub channel: it needs `streams` and wire: 'native', or this client leaves `streams` off",
    );
  });

  test('one several groups read is refused', async () => {
    const n = names();

    await server(n, { group: 'one' });
    await server(n, { group: 'two' });
    await expect(Promise.resolve(client(n).send(n.count, 1))).rejects.toThrow(
      `REDIS: 2 consumer groups read "${n.count}", so a request would run in each`,
    );
  });

  test('a group nothing reads any more, beside the one that does, is warned about', async () => {
    const n = names();

    await server(n);
    // Left behind by a renamed group: no consumer reads through it.
    const raw = new RedisClient(REDIS_URL);

    try {
      await raw.send('XGROUP', ['CREATE', `${n.prefix}:{${n.count}}:in`, 'old-name', '$']);
    } finally {
      raw.close();
    }

    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const items: number[] = [];

      for await (const i of client(n).send<number>(n.count, 2)) items.push(i);

      expect(items).toEqual([0, 1]);
      expect(String(warn.mock.calls[0]?.[0])).toContain('"old-name" that read nothing');
    } finally {
      warn.mockRestore();
    }
  });

  test('a pass made while no group read is checked again once their servers are back', async () => {
    const n = names();
    const key = `${n.prefix}:{${n.count}}:in`;
    const raw = new RedisClient(REDIS_URL);

    try {
      for (const group of ['one', 'two'])
        await raw.send('XGROUP', ['CREATE', key, group, '$', 'MKSTREAM']);
    } finally {
      raw.close();
    }

    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const c = client(n, true, 300);

      // Nothing reads: the request waits (and times out), with a warning.
      await expect(Promise.resolve(c.send(n.count, 1))).rejects.toThrow('within 300ms');
      expect(String(warn.mock.calls[0]?.[0])).toContain('none of the 2 consumer groups');
      await server(n, { group: 'one' });
      await server(n, { group: 'two' });
      await expect(Promise.resolve(c.send(n.count, 1))).rejects.toThrow(
        `REDIS: 2 consumer groups read "${n.count}"`,
      );
    } finally {
      warn.mockRestore();
    }
  });

  test('a group destroyed while the groups are looked at is looked at again', async () => {
    let listed = 0;
    const fake = {
      send: async (command: string, args: string[]) => {
        if (args[0] === 'GROUPS')
          return ++listed === 1 ? [{ name: 'a' }, { name: 'b' }] : [{ name: 'a' }];

        if (args[0] === 'CONSUMERS') throw new Error('NOGROUP No such consumer group');

        throw new Error(`unexpected ${command}`);
      },
    } as never;

    expect(await checkRoute(fake, 'p', 'k')).toBe(true);
    expect(listed).toBe(2);
  });

  test('a pub/sub request to a streams server is logged, once', async () => {
    const n = names();
    const { logs } = await server(n);
    const pubsub = client(n, false, 300);

    for (let i = 0; i < 2; i++)
      await expect(Promise.resolve(pubsub.send(n.count, 1))).rejects.toThrow('within 300ms');

    await until(() => logs.warnings.length > 0, 1000);
    expect(logs.warnings.filter((w) => w.includes('came over pub/sub'))).toHaveLength(1);
  });
});
