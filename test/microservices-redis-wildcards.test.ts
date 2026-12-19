/**
 * The Redis transport's `wildcards` against a real Redis (TEST_REDIS_URL): requests and
 * events handled under the pattern their channel matched, the channel length limit, drain,
 * an outage, and interop with the reference implementation both ways (TEST_NEST_DIR). The
 * subscriber, its RESP reader and the routing of overlapping patterns have tests of their own.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { join } from 'node:path';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  EventPattern,
  MessagePattern,
  RedisContext,
  Transport,
  type Wire,
} from 'bunavel/microservices';
import { closeEdge, gate, track, waitFor } from './fixtures/microservices-edge';
import { captureLogs } from './fixtures/microservices-helpers';
import { redisProxy } from './fixtures/redis-proxy';

afterEach(closeEdge);

const REDIS_URL = process.env.TEST_REDIS_URL;
const NEST_DIR = process.env.TEST_NEST_DIR;

const ns = `wild${crypto.randomUUID().slice(0, 8)}`;
const P = (name: string) => `${ns}.${name}`;
const audits: unknown[] = [];
const hold = { gate: gate(), entered: false };

@Controller()
class Wild {
  @MessagePattern(P('users.*'))
  users(data: unknown, ctx: RedisContext) {
    return { data, channel: ctx.getChannel() };
  }
  @MessagePattern(P('users.admin'))
  admin() {
    return 'exact';
  }
  @MessagePattern(P('count.*'))
  async *count(n: number) {
    for (let i = 0; i < n; i++) yield i;
  }
  @EventPattern(P('audit.*'))
  audit(data: unknown, ctx: RedisContext) {
    audits.push({ data, channel: ctx.getChannel() });
  }
  @MessagePattern(P('slow.*'))
  async slow() {
    hold.entered = true;
    await hold.gate.promise;

    return 'late';
  }
}
@Module({ controllers: [Wild] })
class WildModule {}

/** What a client gets from a wildcard server with Wild's patterns (both implementations). */
const answers = {
  created: { ok: { data: { id: 1 }, channel: P('users.created') } },
  deep: { ok: { data: 2, channel: P('users.a.b') } },
  admin: { ok: 'exact' },
  count: { ok: [0, 1, 2] },
};

async function startWild(url = REDIS_URL!, extra: object = {}, wire?: Wire) {
  const app = await Bunavel.createMicroservice(WildModule, {
    transport: Transport.REDIS,
    wire,
    options: { url, wildcards: true, ...extra },
  });
  const logs = captureLogs();

  app.logger = logs.logger;
  track(app);
  await app.listen();

  return { app, logs };
}

async function askWild(url = REDIS_URL!, wire?: Wire) {
  const client = track(
    createClient({ transport: Transport.REDIS, wire, options: { url }, timeout: 3000 }),
  );
  const out: Record<string, unknown> = {};

  const settle = async (name: string, fn: () => Promise<unknown>) => {
    try {
      out[name] = { ok: await fn() };
    } catch (e) {
      out[name] = { err: (e as Error).message };
    }
  };

  await settle('created', () => client.send(P('users.created'), { id: 1 }).toPromise());
  await settle('deep', () => client.send(P('users.a.b'), 2).toPromise());
  await settle('admin', () => client.send(P('users.admin'), {}).toPromise());
  await settle('count', async () => {
    const items: unknown[] = [];

    for await (const i of client.send(P('count.three'), 3)) items.push(i);

    return items;
  });
  await client.emit(P('audit.login'), { who: 'ada' });

  return { client, out };
}

describe.skipIf(!REDIS_URL)('a wildcard server on Redis', () => {
  test('requests and events are handled under the pattern their channel matched', async () => {
    await startWild();
    audits.length = 0;
    const { out } = await askWild();

    expect(out).toEqual(answers);
    await waitFor(() => audits.length === 1);
    expect(audits).toEqual([{ data: { who: 'ada' }, channel: P('audit.login') }]);
  });

  test('the exact handler alone answers its channel; replies are not taken for requests', async () => {
    const { logs } = await startWild();
    const client = track(
      createClient({ transport: Transport.REDIS, options: { url: REDIS_URL }, timeout: 3000 }),
    );
    const replies: string[] = [];
    // Listen on the reply channel of users.admin: one reply, from the exact handler.
    const spy = new RedisClient(REDIS_URL!);

    track({ close: async () => spy.close() });
    await spy.subscribe(`${P('users.admin')}.reply`, (m) => void replies.push(m));
    expect(await client.send(P('users.admin'), null)).toBe('exact');
    await Bun.sleep(50);
    expect(replies.map((r) => JSON.parse(r).response)).toEqual(['exact']);
    expect(logs.errors).toEqual([]);
  });

  test('a request on a channel over maxWildcardChannelLength is dropped', async () => {
    const { logs } = await startWild(REDIS_URL, { maxWildcardChannelLength: 30 });
    const client = track(
      createClient({ transport: Transport.REDIS, options: { url: REDIS_URL }, timeout: 300 }),
    );
    const long = P(`users.${'x'.repeat(40)}`);

    expect(await client.send(P('users.y'), 1).then((r) => (r as { data: unknown }).data)).toBe(1);
    expect(await client.send(long, 1).catch((e: unknown) => (e as Error).name)).toBe(
      'RpcTimeoutError',
    );
    expect(logs.warnings.some((w) => w.includes('maxWildcardChannelLength 30'))).toBe(true);
  });

  test('draining unsubscribes the patterns; a request in flight is still answered', async () => {
    hold.gate = gate();
    hold.entered = false;
    const { app } = await startWild();
    const client = track(
      createClient({ transport: Transport.REDIS, options: { url: REDIS_URL }, timeout: 3000 }),
    );
    const late = client.send(P('slow.x'), null).toPromise();

    await waitFor(() => hold.entered);
    const closing = app.close();
    const raw = new RedisClient(REDIS_URL!);

    track({ close: async () => raw.close() });
    // Unsubscribed (PUNSUBSCRIBE): a request published now reaches nobody.
    await waitFor(async () => (await raw.publish(P('users.drain'), '{}')) === 0, 3000);
    hold.gate.open();
    expect(await late).toBe('late');
    await closing;
    // Closed, the subscriber connection is gone too.
    expect(await raw.publish(P('users.after'), '{}')).toBe(0);
  });

  test('after Redis drops everyone, the patterns come back and a request made meanwhile is answered', async () => {
    // Server and client both reach Redis through the proxy: dropping it is a Redis outage.
    const px = redisProxy(REDIS_URL!);

    track({ close: async () => px.stop() });
    const { logs } = await startWild(px.url);
    const client = track(
      createClient({ transport: Transport.REDIS, options: { url: px.url }, timeout: 5000 }),
    );

    expect(await client.send(P('users.before'), 1)).toEqual({
      data: 1,
      channel: P('users.before'),
    });

    for (let round = 0; round < 3; round++) {
      px.mode = 'refuse';
      px.killAll();
      await waitFor(() => !client.connected);
      // Sent after the reconnect; until the server's patterns are back it reaches nobody,
      // and the client publishes it again (a pattern subscription counts as a receiver).
      const during = client.send(P('users.during'), round).toPromise();

      await Bun.sleep(150);
      px.mode = 'pass';
      expect(await during).toEqual({ data: round, channel: P('users.during') });
    }

    expect(logs.warnings.some((w) => w.includes('pattern subscriber'))).toBe(true);
  }, 30_000);

  test('close() closes every connection it opened, the pattern subscriber too', async () => {
    const px = redisProxy(REDIS_URL!);

    track({ close: async () => px.stop() });
    const { app } = await startWild(px.url);

    await waitFor(() => px.connections >= 2, 3000, 'the publisher and the subscriber');
    await app.close();
    await waitFor(() => px.connections === 0, 3000, 'no connection left');
  });

  test('`connection` with wildcards is refused', async () => {
    await expect(() =>
      Bunavel.createMicroservice(WildModule, {
        transport: Transport.REDIS,
        options: { connection: 'default', wildcards: true },
      }),
    ).toThrow('wildcards');
  });
});

const nodeEnv = { ...process.env, NODE_PATH: NEST_DIR ? join(NEST_DIR, 'node_modules') : '' };
const fixture = join(import.meta.dir, 'fixtures', 'nest-microservices', 'redis-wildcards.cjs');

describe.skipIf(!REDIS_URL || !NEST_DIR)(
  'Redis wildcards with the reference implementation',
  () => {
    test('a reference client calls a bunavel wildcard server', async () => {
      await startWild(REDIS_URL, {}, 'nest');
      audits.length = 0;
      const child = Bun.spawn(['node', fixture, 'client', REDIS_URL!, ns], {
        env: nodeEnv,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);

      if (code !== 0) throw new Error(`Reference client failed (${code}): ${err}`);

      const line = out.split('\n').find((l) => l.startsWith('RESULT '))!;

      expect(JSON.parse(line.slice('RESULT '.length))).toEqual(answers);
      await waitFor(() => audits.length === 1);
      expect(audits).toEqual([{ data: { who: 'ada' }, channel: P('audit.login') }]);
    }, 20_000);

    test('a bunavel client calls a reference wildcard server', async () => {
      const child = Bun.spawn(['node', fixture, 'server', REDIS_URL!, ns], {
        env: nodeEnv,
        stdout: 'pipe',
        stderr: 'pipe',
      });

      track({
        close: async () => {
          child.kill('SIGTERM');
          await child.exited;
        },
      });
      const reader = child.stdout.getReader();
      let printed = '';

      while (!printed.includes('READY')) {
        const { value, done } = await reader.read();

        if (done)
          throw new Error(`Reference server exited: ${await new Response(child.stderr).text()}`);

        printed += new TextDecoder().decode(value);
      }

      const { out } = await askWild(REDIS_URL, 'nest');

      expect(out).toEqual(answers);
      await waitFor(async () => {
        const { value } = await reader.read();

        printed += new TextDecoder().decode(value);

        return printed.includes('EVENT ');
      });
      expect(printed).toContain(
        `EVENT ${JSON.stringify({ data: { who: 'ada' }, channel: P('audit.login') })}`,
      );
    }, 20_000);
  },
);
