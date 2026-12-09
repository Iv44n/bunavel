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
import {
  RunningEntries,
  StreamsReclaimer,
} from '../packages/microservices/src/transports/redis/streams/streams-reclaim';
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
    await until(async () => Number(await raw.send('XLEN', [dead])) === 1, 5000);
    // The first delivery, and the one reclaim maxDeliveries allows.
    expect(runs).toEqual(['doomed', 'doomed']);
    const entries = (await raw.send('XRANGE', [dead, '-', '+'])) as Array<[string, string[]]>;
    expect(entries[0]![1]).toContain('deliveries');
    expect(logs.warnings.some((w) => w.includes('moved to its dead stream'))).toBe(true);
    const pending = (await raw.send('XPENDING', [`${n.prefix}:{${n.fail}}:in`, 'bunavel'])) as [
      number,
    ];
    expect(pending[0]).toBe(0);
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

describe('Redis streams reclaimer', () => {
  const config = (o: RedisStreamsOptions = {}) => streamsConfig({ prefix: 'bv', ...o });

  test('a refused XCLAIM of running entries leaves claiming and dead-lettering going, warned once', async () => {
    const commands: string[] = [];
    const fake = {
      send: async (command: string) => {
        commands.push(command);
        if (command === 'XCLAIM') throw new Error('NOPERM this user has no permissions');
        if (command === 'XAUTOCLAIM') return ['0-0', [['1-0', ['v', '1']]], []];
        return [];
      },
    } as never;
    const running = new RunningEntries();
    running.add('k', '9-0');
    const ran: string[] = [];
    const logs = captureLogs();
    const reclaimer = new StreamsReclaimer(
      () => fake,
      config(),
      'me',
      [{ key: 'k', route: 'r' }],
      logs.logger,
      (_route, _key, id) => ran.push(id),
      false,
      undefined,
      running,
    );
    await reclaimer.pass();
    await reclaimer.pass();
    expect(ran).toEqual(['1-0', '1-0']);
    expect(commands).toContain('XPENDING');
    expect(logs.warnings.filter((w) => w.includes('XCLAIM'))).toHaveLength(1);
  });

  test('claimInterval, stretched by its jitter, must be below claimIdle', () => {
    const build = (claimInterval: number) =>
      new StreamsReclaimer(
        () => undefined,
        config({ claimIdle: 100, claimInterval }),
        'me',
        [],
        captureLogs().logger,
        () => {},
      );
    expect(() => build(100)).toThrow('streams.claimInterval (100 ms) times 1.2');
    // 90 ms can stretch to 108 ms, past an idle time of 100 ms.
    expect(() => build(90)).toThrow('must be below streams.claimIdle (100 ms)');
    expect(() => build(80)).not.toThrow();
  });
});
