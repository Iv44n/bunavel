/**
 * A Redis request PUBLISH counted no receiver for (a server not subscribed yet, or not again
 * after a reconnect): held and published again only for a while after the client connects,
 * on a single Redis, probing per pattern; never on a Redis Cluster. Fakes pin the client's
 * order of operations; TEST_REDIS_URL and a local redis-server (for a cluster) run the rest.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Bunavel, Controller, Module } from 'bunavel';
import { ClientProxy, createClient, MessagePattern, Transport } from 'bunavel/microservices';
import { RedisModule } from 'bunavel/redis';
import { RedisClientTransport } from '../packages/microservices/src/transports/redis/redis-client';
import { RecentRequests } from '../packages/microservices/src/transports/redis/recent-requests';
import { RedisRepublisher } from '../packages/microservices/src/transports/redis/redis-republish';
import { closeEdge, gate, track, waitFor } from './fixtures/microservices-edge';
import { redisProxy } from './fixtures/redis-proxy';
import { captureLogs } from './fixtures/microservices-helpers';

afterEach(closeEdge);

const REDIS_URL = process.env.TEST_REDIS_URL;

describe('RedisRepublisher', () => {
  test('holds requests only within the window after a connect, and never on a cluster', async () => {
    const r = new RedisRepublisher(async () => 'no', 50);

    expect(r.active).toBe(false);
    r.connected();
    expect(r.active).toBe(true);
    await Bun.sleep(70);
    expect(r.active).toBe(false);
    r.connected();
    r.clustered = true;
    expect(r.active).toBe(false);
  });

  test('requests on one pattern share one probe and are released together', async () => {
    const probes: string[] = [];
    let answer: 'yes' | 'no' = 'no';
    const r = new RedisRepublisher(async (p) => {
      probes.push(p);

      return answer;
    }, 5000);

    r.connected();
    const waits = Array.from({ length: 50 }, () => r.wait('a', () => true));

    await waitFor(() => probes.length >= 2);
    expect(new Set(probes)).toEqual(new Set(['a']));
    answer = 'yes';
    expect(await Promise.all(waits)).toEqual(Array(50).fill(true));
    // One probe loop for 50 requests, backing off: a handful of probes, not one per request.
    expect(probes.length).toBeLessThan(10);
  });

  test('a request that is gone (timed out, cancelled) is let go and stops the probing', async () => {
    let probes = 0;
    const r = new RedisRepublisher(async () => (probes++, 'no'), 5000);

    r.connected();
    let alive = true;
    const waited = r.wait('a', () => alive);

    await waitFor(() => probes >= 1);
    alive = false;
    expect(await waited).toBe(false);
    const after = probes;

    await Bun.sleep(150);
    expect(probes).toBe(after);
  });

  test('when only a pattern subscription might match, one request finds out for the rest', async () => {
    const r = new RedisRepublisher(async () => 'maybe', 5000);

    r.connected();
    const released: number[] = [];
    const waits = [0, 1, 2].map((i) => r.wait('a', () => true).then((v) => (released.push(i), v)));

    await waitFor(() => released.length === 1);
    await Bun.sleep(10);
    expect(released.length).toBe(1);
    // delivered() lets the rest go now, not one per probe.
    r.delivered('a');
    await Bun.sleep(1);
    expect(released.length).toBe(3);
    expect(await Promise.all(waits)).toEqual([true, true, true]);
  });

  test('the window closing lets waiting requests go without publishing', async () => {
    const r = new RedisRepublisher(async () => 'no', 60);

    r.connected();
    expect(await r.wait('a', () => true)).toBe(false);
  });

  test('close() lets waiting requests go at once', async () => {
    const r = new RedisRepublisher(async () => 'no', 60_000);

    r.connected();
    let settled: boolean | undefined;

    void r.wait('b', () => true).then((v) => (settled = v));
    await Bun.sleep(5);
    r.close();
    await Bun.sleep(1);
    expect(settled).toBe(false);
  });
});

describe('RecentRequests', () => {
  test('a request id is a repeat on its channel only, for one to two spans', () => {
    let now = 0;
    const recent = new RecentRequests(1000, 100, () => now);

    expect(recent.repeated('a', '1')).toBe(false);
    expect(recent.repeated('a', '1')).toBe(true);
    expect(recent.repeated('b', '1')).toBe(false);
    expect(recent.repeated('a', 1)).toBe(true);
    // Events (no id) are never repeats.
    expect(recent.repeated('a', undefined)).toBe(false);
    expect(recent.repeated('a', undefined)).toBe(false);
    now = 1500;
    expect(recent.repeated('a', '1')).toBe(true);
    now = 2600;
    // A client that numbers its requests from 1 again after a restart is answered.
    expect(recent.repeated('a', '1')).toBe(false);
    now = 10_000;
    expect(recent.repeated('a', '1')).toBe(false);
  });

  test('past its capacity a generation starts over: memory stays bounded, lookups O(1)', () => {
    const recent = new RecentRequests(60_000, 1000, () => 0);

    for (let i = 0; i < 1000; i++) recent.repeated('a', i);

    // The previous generation still answers.
    expect(recent.repeated('a', 999)).toBe(true);

    for (let i = 1000; i < 3000; i++) recent.repeated('a', i);

    expect(recent.repeated('a', 0)).toBe(false);
    const started = performance.now();

    for (let i = 0; i < 200_000; i++) recent.repeated('a', `x${i}`);

    expect(performance.now() - started).toBeLessThan(1000);
  });
});

/**
 * A client on a borrowed connection whose pubsub the test drives: `receivers` is what each
 * PUBLISH answers, `ready` gates the subscriber, `info` is what INFO cluster says.
 */
function fakeClient(opts: {
  receivers: () => number;
  info?: string;
  ready?: () => Promise<void>;
  /** What PUBSUB NUMSUB says for any channel. */
  numsub?: number;
}) {
  const published: string[] = [];
  const pubsub = {
    publish: async (channel: string) => {
      published.push(channel);

      return opts.receivers();
    },
    subscribe: async () => async () => {},
    close: async () => {},
    ready: opts.ready,
  };
  const client = {
    connected: true,
    send: async (command: string, args: string[]) => {
      if (command === 'INFO') {
        if (opts.info === 'fail') throw new Error('NOPERM');

        return opts.info ?? 'cluster_enabled:0';
      }

      return args[0] === 'NUMSUB' ? [args[1], opts.numsub ?? 0] : 0;
    },
  };
  const resolve = <T>(token: unknown) =>
    (token === RedisModule.pubsub()
      ? pubsub
      : token === RedisModule.token()
        ? client
        : undefined) as T;
  const transport = new RedisClientTransport({ connection: 'default' }, resolve);

  return { transport, published };
}

describe('the Redis client publishing a request', () => {
  test('waits for its own subscriber to be ready before each publish', async () => {
    const ready = gate();
    const { transport, published } = fakeClient({ receivers: () => 1, ready: () => ready.promise });
    const client = track(new ClientProxy(transport, { timeout: 2000 }));

    await client.connect();
    const sent = { packet: () => {}, fail: () => {} };

    transport.send({ pattern: 'p', data: 1, id: 'x' }, sent);
    await Bun.sleep(30);
    expect(published).toEqual([]);
    ready.open();
    await waitFor(() => published.length === 1);
  });

  test('a request that times out while the subscriber is away is never published', async () => {
    const ready = gate();
    const { transport, published } = fakeClient({ receivers: () => 1, ready: () => ready.promise });
    const client = track(new ClientProxy(transport, { timeout: 50 }));

    expect(await client.send('p', 1).catch((e: unknown) => (e as Error).name)).toBe(
      'RpcTimeoutError',
    );
    ready.open();
    await Bun.sleep(30);
    expect(published).toEqual([]);
  });

  test('a request nobody received stops being published once it times out or is cancelled', async () => {
    const { transport, published } = fakeClient({ receivers: () => 0 });
    const client = track(new ClientProxy(transport, { timeout: 150 }));
    const timedOut = await client.send('p', 1).catch((e: unknown) => (e as Error).name);

    expect(timedOut).toBe('RpcTimeoutError');
    const abort = new AbortController();
    const aborted = client
      .send('q', 1, { signal: abort.signal })
      .toPromise()
      .catch(() => 'aborted');

    await Bun.sleep(50);
    abort.abort();
    expect(await aborted).toBe('aborted');
    const count = published.length;

    await Bun.sleep(700);
    expect(published.length).toBe(count);
    // Nothing reported a receiver: each was published once (the probe found no server).
    expect(published).toEqual(['p', 'q']);
  });

  test('INFO failing counts as a cluster: a request nobody received is not published again', async () => {
    const { transport, published } = fakeClient({ receivers: () => 0, info: 'fail', numsub: 1 });
    const client = track(new ClientProxy(transport, { timeout: 200 }));

    expect(await client.send('p', 1).catch((e: unknown) => (e as Error).name)).toBe(
      'RpcTimeoutError',
    );
    expect(published).toEqual(['p']);
  });

  test('on a cluster a request nobody received is not published again', async () => {
    const { transport, published } = fakeClient({
      receivers: () => 0,
      info: '# Cluster\r\ncluster_enabled:1\r\n',
      // A server subscribed on this node too: off a cluster, that would publish it again.
      numsub: 1,
    });
    const client = track(new ClientProxy(transport, { timeout: 200 }));

    expect(await client.send('p', 1).catch((e: unknown) => (e as Error).name)).toBe(
      'RpcTimeoutError',
    );
    expect(published).toEqual(['p']);
  });
});

const runs = { count: 0 };
const p = `repub${crypto.randomUUID().slice(0, 8)}`;

@Controller()
class Echo {
  @MessagePattern(`${p}.echo`)
  async echo(data: unknown) {
    runs.count++;
    await Bun.sleep(200);

    return data;
  }
}
@Module({ controllers: [Echo] })
class EchoModule {}

async function server(url: string) {
  const app = await Bunavel.createMicroservice(EchoModule, {
    transport: Transport.REDIS,
    options: { url },
  });

  app.logger = captureLogs().logger;
  track(app);

  return app;
}

describe.skipIf(!REDIS_URL)('a Redis server and a request published twice', () => {
  test('runs it once, and warns', async () => {
    runs.count = 0;
    const app = await Bunavel.createMicroservice(EchoModule, {
      transport: Transport.REDIS,
      options: { url: REDIS_URL },
    });
    const logs = captureLogs();

    app.logger = logs.logger;
    track(app);
    await app.listen();
    const raw = new RedisClient(REDIS_URL!);

    track({ close: async () => raw.close() });
    const request = JSON.stringify({
      pattern: `${p}.echo`,
      data: 'twice',
      id: crypto.randomUUID(),
    });

    expect(await raw.publish(`${p}.echo`, request)).toBe(1);
    expect(await raw.publish(`${p}.echo`, request)).toBe(1);
    await Bun.sleep(400);
    expect(runs.count).toBe(1);
    expect(logs.warnings.some((w) => w.includes('a duplicate'))).toBe(true);
  });
});

describe.skipIf(!REDIS_URL)('the Redis client after a reconnect', () => {
  test('publishes again within the window after each (re)connect, not between', async () => {
    const px = redisProxy(REDIS_URL!);

    track({ close: async () => px.stop() });
    const transport = new RedisClientTransport({ url: px.url }, undefined, {}, 100);
    const client = track(new ClientProxy(transport));

    await client.connect();
    const republisher = (transport as unknown as { republisher: RedisRepublisher }).republisher;

    expect(republisher.active).toBe(true);
    await Bun.sleep(150);
    expect(republisher.active).toBe(false);
    px.killAll();
    await waitFor(() => !client.connected);
    await waitFor(() => client.connected, 5000);
    expect(republisher.active).toBe(true);
  });
});

describe.skipIf(!REDIS_URL)('a request sent before its server listens', () => {
  test('is answered once the server subscribes, and runs once', async () => {
    runs.count = 0;
    const app = await server(REDIS_URL!);
    const client = track(
      createClient({ transport: Transport.REDIS, options: { url: REDIS_URL }, timeout: 5000 }),
    );
    const early = client.send(`${p}.echo`, 'early').toPromise();

    await Bun.sleep(300);
    await app.listen();
    expect(await early).toBe('early');
    await Bun.sleep(300);
    expect(runs.count).toBe(1);
  });
});

// A local cluster of three redis-server nodes (redis-cli creates it): PUBLISH there counts
// only the node it was sent to, and the message reaches the others too.
const redisServer = Bun.which('redis-server');
const redisCli = Bun.which('redis-cli');

async function startCluster(): Promise<number[]> {
  // The cluster bus listens on port + 10000: keep both in range.
  const base = 21000 + Math.floor(Math.random() * 8000);
  const ports = [base, base + 1, base + 2];
  const dir = `${process.env.TMPDIR ?? '/tmp'}/bunavel-cluster-${crypto.randomUUID().slice(0, 8)}`;

  for (const port of ports) {
    const child = Bun.spawn(
      [
        redisServer!,
        '--port',
        `${port}`,
        '--bind',
        '127.0.0.1',
        '--cluster-enabled',
        'yes',
        '--cluster-config-file',
        `${dir}-${port}.conf`,
        '--save',
        '',
        '--appendonly',
        'no',
      ],
      { stdout: 'ignore', stderr: 'ignore' },
    );

    track({ close: async () => void child.kill('SIGKILL') });
  }

  for (const port of ports) {
    const probe = new RedisClient(`redis://127.0.0.1:${port}`, { connectionTimeout: 200 });

    await waitFor(
      () =>
        probe.ping().then(
          () => true,
          () => false,
        ),
      5000,
      `node ${port}`,
    );
    probe.close();
  }

  const create = Bun.spawn(
    [
      redisCli!,
      '--cluster',
      'create',
      ...ports.map((port) => `127.0.0.1:${port}`),
      '--cluster-replicas',
      '0',
      '--cluster-yes',
    ],
    { stdout: 'ignore', stderr: 'ignore' },
  );

  if ((await create.exited) !== 0) throw new Error('redis-cli --cluster create failed');

  const admin = new RedisClient(`redis://127.0.0.1:${ports[0]}`);

  await waitFor(async () =>
    String(await admin.send('CLUSTER', ['INFO'])).includes('cluster_state:ok'),
  );
  admin.close();

  return ports;
}

describe.skipIf(!redisServer || !redisCli)('on a Redis Cluster', () => {
  test('a request is not published again: the handler runs once', async () => {
    const [a, b] = await startCluster();

    runs.count = 0;
    const app = await server(`redis://127.0.0.1:${b}`);

    await app.listen();
    const client = track(
      createClient({
        transport: Transport.REDIS,
        options: { url: `redis://127.0.0.1:${a}` },
        timeout: 5000,
      }),
    );

    // Client and server on different nodes: PUBLISH on the client's node counts nobody.
    expect(await client.send(`${p}.echo`, 'x')).toBe('x');
    await Bun.sleep(500);
    expect(runs.count).toBe(1);
  }, 20_000);
});
