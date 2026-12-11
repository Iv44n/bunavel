/**
 * Redis streams' pending entries (TEST_REDIS_URL): taken over from a server that died, moved
 * to the dead stream after `maxDeliveries`, and a group falling behind the stream's cap.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  EventPattern,
  MessagePattern,
  Transport,
  type ClientOptions,
  type MicroserviceOptions,
  type RedisStreamsOptions,
} from 'bunavel/microservices';
import { StreamsReclaimer } from '../packages/microservices/src/transports/redis/streams/streams-reclaim';
import { streamsConfig } from '../packages/microservices/src/transports/redis/streams/streams-keys';
import { captureLogs } from './fixtures/microservices-helpers';

/** Poll an async condition until it holds, or fail after `ms`. */
async function until(fn: () => Promise<boolean>, ms: number): Promise<void> {
  const end = Date.now() + ms;

  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');

    await Bun.sleep(20);
  }
}

const REDIS_URL = process.env.TEST_REDIS_URL;

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const item of opened.splice(0).reverse()) await item.close().catch(() => {});
});

let tests = 0;

function names() {
  const n = `r${++tests}${crypto.randomUUID().slice(0, 6)}`;

  return { echo: `${n}.echo`, fail: `${n}.fail`, prefix: `bvtest:${n}` };
}

function redis(): RedisClient {
  const client = new RedisClient(REDIS_URL);

  opened.push({ close: async () => client.close() });

  return client;
}

async function server(n: ReturnType<typeof names>, streams: RedisStreamsOptions, runs: unknown[]) {
  @Controller()
  class Reclaim {
    @MessagePattern(n.echo)
    echo(data: unknown) {
      runs.push(data);

      return { echoed: data };
    }
    @EventPattern(n.fail)
    fail(data: unknown) {
      runs.push(data);
      throw new Error('always fails');
    }
  }
  @Module({ controllers: [Reclaim] })
  class ReclaimModule {}
  const app = await Bunavel.createMicroservice(ReclaimModule, {
    transport: Transport.REDIS,
    wire: 'native',
    options: { url: REDIS_URL, streams: { prefix: n.prefix, block: 100, ...streams } },
  } as MicroserviceOptions);
  const logs = captureLogs();

  app.logger = logs.logger;
  opened.push(app);
  await app.listen();

  return { app, logs };
}

const client = (n: ReturnType<typeof names>, timeout = 5000) => {
  const proxy = createClient({
    transport: Transport.REDIS,
    wire: 'native',
    options: { url: REDIS_URL, streams: { prefix: n.prefix } },
    timeout,
  } as ClientOptions);

  opened.push(proxy);

  return proxy;
};

describe.skipIf(!REDIS_URL)('Redis streams: pending entries', () => {
  /** A server whose handlers take `ms`: `track` counts runs and the most at once. */
  async function slowServer(
    n: ReturnType<typeof names>,
    streams: RedisStreamsOptions,
    ms: number,
    track: { runs: number; now: number; most: number },
  ) {
    const slow = async () => {
      track.runs++;
      track.most = Math.max(track.most, ++track.now);
      await Bun.sleep(ms);
      track.now--;
    };

    @Controller()
    class Slow {
      @MessagePattern(n.echo)
      async echo(data: unknown) {
        await slow();

        return { echoed: data };
      }
      @EventPattern(n.fail)
      async event() {
        await slow();
      }
    }
    @Module({ controllers: [Slow] })
    class SlowModule {}
    const app = await Bunavel.createMicroservice(SlowModule, {
      transport: Transport.REDIS,
      wire: 'native',
      options: { url: REDIS_URL, streams: { prefix: n.prefix, block: 100, ...streams } },
    } as MicroserviceOptions);
    const logs = captureLogs();

    app.logger = logs.logger;
    opened.push(app);
    await app.listen();

    return { app, logs };
  }

  test('a request still running past claimIdle is not claimed and run again', async () => {
    const n = names();
    const track = { runs: 0, now: 0, most: 0 };
    const { logs } = await slowServer(n, { claimIdle: 150, claimInterval: 100 }, 700, track);

    expect(await client(n).send(n.echo, 'long')).toEqual({ echoed: 'long' });
    expect(track.runs).toBe(1);
    expect(logs.warnings.some((w) => w.includes('pending too long'))).toBe(false);
  });

  test('entries claimed past `count` hold the reader back: it never reads without a limit', async () => {
    const n = names();
    const key = `${n.prefix}:{${n.fail}}:in`;
    const raw = redis();

    await raw.send('XGROUP', ['CREATE', key, 'bunavel', '$', 'MKSTREAM']);
    const c = client(n);

    for (let i = 0; i < 5; i++) await c.emit(n.fail, i);

    // A server that read them and died.
    await raw.send('XREADGROUP', ['GROUP', 'bunavel', 'dead', 'COUNT', '5', 'STREAMS', key, '>']);
    const track = { runs: 0, now: 0, most: 0 };

    await slowServer(n, { count: 2, claimIdle: 100, claimInterval: 60 }, 400, track);
    // The five claimed run at once, past count; meanwhile ten more arrive.
    await until(async () => track.now === 5, 3000);

    for (let i = 0; i < 10; i++) await c.emit(n.fail, 10 + i);

    await until(async () => track.runs === 15, 5000);
    // The five, and at most `count` from a read already waiting when they were claimed.
    expect(track.most).toBeLessThanOrEqual(7);
  });

  test('a request a dead server left pending is run by another', async () => {
    const n = names();
    const key = `${n.prefix}:{${n.echo}}:in`;
    const raw = redis();

    // The group, then a "server" that reads the request and dies without acking it.
    await raw.send('XGROUP', ['CREATE', key, 'bunavel', '$', 'MKSTREAM']);
    // A reply stream starts when it is awaited.
    const reply = Promise.resolve(client(n).send(n.echo, 'orphan'));

    await until(async () => Number(await raw.send('XLEN', [key])) === 1, 3000);
    await raw.send('XREADGROUP', ['GROUP', 'bunavel', 'dead', 'COUNT', '1', 'STREAMS', key, '>']);
    const runs: unknown[] = [];
    const { logs } = await server(n, { claimIdle: 200, claimInterval: 150 }, runs);

    expect(await reply).toEqual({ echoed: 'orphan' });
    expect(runs).toEqual(['orphan']);
    expect(logs.warnings.some((w) => w.includes('pending too long'))).toBe(true);
  });

  test('an event that keeps failing goes to the dead stream after maxDeliveries', async () => {
    const n = names();
    const runs: unknown[] = [];
    const { logs } = await server(
      n,
      { claimIdle: 200, claimInterval: 100, maxDeliveries: 2 },
      runs,
    );

    await client(n).emit(n.fail, 'doomed');
    const raw = redis();
    const dead = `${n.prefix}:{${n.fail}}:dead`;
    // Warned once copied to the dead stream and acked.
    const movedWarning = async () =>
      logs.warnings.some((w) => w.includes('moved to its dead stream'));

    await until(movedWarning, 5000);
    expect(Number(await raw.send('XLEN', [dead]))).toBe(1);
    // The first delivery, and the one reclaim maxDeliveries allows.
    expect(runs).toEqual(['doomed', 'doomed']);
    const entries = (await raw.send('XRANGE', [dead, '-', '+'])) as Array<[string, string[]]>;

    expect(entries[0]![1]).toContain('deliveries');
    const pending = (await raw.send('XPENDING', [`${n.prefix}:{${n.fail}}:in`, 'bunavel'])) as [
      number,
    ];

    expect(pending[0]).toBe(0);
  });

  test('an entry out of deliveries that crosses claimIdle mid-pass is dead-lettered, not run', async () => {
    const n = names();
    const key = `${n.prefix}:{${n.fail}}:in`;
    const raw = redis();

    await raw.send('XGROUP', ['CREATE', key, 'bunavel', '$', 'MKSTREAM']);
    const entryId = String(await raw.send('XADD', [key, '*', 'v', '1']));

    // A server that read it, ran out of deliveries (2 of 2) and died.
    await raw.send('XREADGROUP', ['GROUP', 'bunavel', 'dead', 'COUNT', '1', 'STREAMS', key, '>']);
    const owned = [key, 'bunavel', 'dead', '0', entryId, 'RETRYCOUNT', '2', 'JUSTID'];

    await raw.send('XCLAIM', owned);
    // Just under claimIdle at the XPENDING; just past it right after (deliveries unchanged).
    const crossing = {
      send: async (command: string, args: string[]) => {
        const reply = await raw.send(command, args);

        if (command === 'XPENDING') await raw.send('XCLAIM', [...owned, 'IDLE', '600000']);

        return reply;
      },
    } as unknown as RedisClient;
    const ran: string[] = [];
    const logs = captureLogs();
    const reclaimer = new StreamsReclaimer(
      () => crossing,
      { ...streamsConfig({ prefix: n.prefix }), claimIdle: 60_000, maxDeliveries: 2 },
      'me',
      [{ key, route: n.fail }],
      logs.logger,
      (_route, _key, runId) => ran.push(runId),
    );

    // The first pass leaves it (not past claimIdle in its XPENDING), the second dead-letters it.
    await reclaimer.pass();
    await reclaimer.pass();
    expect(ran).toEqual([]);
    expect(Number(await raw.send('XLEN', [`${n.prefix}:{${n.fail}}:dead`]))).toBe(1);
    expect(logs.warnings.some((w) => w.includes('moved to its dead stream'))).toBe(true);
  });

  test('a group falling behind the cap is warned about, once', async () => {
    const n = names();
    const key = `${n.prefix}:{${n.echo}}:in`;
    const raw = redis();

    for (let i = 0; i < 9; i++) await raw.send('XADD', [key, '*', 'v', '1']);

    // A group that hasn't read any of it.
    await raw.send('XGROUP', ['CREATE', key, 'bunavel', '0']);
    const logs = captureLogs();
    const reclaimer = new StreamsReclaimer(
      () => raw,
      { ...streamsConfig({ prefix: n.prefix }), maxLength: 10 },
      'me',
      [{ key, route: n.echo }],
      logs.logger,
      () => {},
    );

    await reclaimer.pass();
    await reclaimer.pass();
    expect(logs.warnings).toEqual([
      `REDIS: group "bunavel" of "${key}" is 9 entries behind, near the stream's maxLength (10): trimming will lose entries nobody read`,
    ]);
  });
});
