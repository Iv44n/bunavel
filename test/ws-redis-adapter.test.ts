import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Bunavel, Module, type Application } from 'bunavel';
import { Redis, RedisModule, RedisWsAdapter, type PubSubLogger } from 'bunavel/redis';
import { connectWs, type WsTestClient } from 'bunavel/testing';
import { SubscribeMessage, WebSocketGateway, WsServer, type WsCtx } from 'bunavel/ws';
import { listenLocal } from './fixtures/listen';

const REDIS_URL = process.env.TEST_REDIS_URL;

if (process.env.TEST_REQUIRE_SERVICES && !REDIS_URL)
  throw new Error('TEST_REDIS_URL is required when TEST_REQUIRE_SERVICES is set');

@WebSocketGateway('/live', { origin: '*' })
class LiveGateway {
  @SubscribeMessage('join')
  join(ctx: WsCtx) {
    ctx.client.join(ctx.data as string);

    return true;
  }

  @SubscribeMessage('say')
  say(ctx: WsCtx) {
    ctx.client.broadcast('room', 'said', ctx.data);
  }
}

@WebSocketGateway('/other', { origin: '*' })
class OtherGateway {
  @SubscribeMessage('join')
  join(ctx: WsCtx) {
    ctx.client.join(ctx.data as string);

    return true;
  }
}

describe.skipIf(!REDIS_URL)('RedisWsAdapter (two app instances, one Redis)', () => {
  const channel = `bunavel:ws:test:${crypto.randomUUID()}`;
  const apps: Application[] = [];
  const urls: URL[] = [];

  beforeAll(async () => {
    @Module({ imports: [RedisModule.forRoot(REDIS_URL!)], providers: [LiveGateway, OtherGateway] })
    class AppModule {}

    for (let i = 0; i < 2; i++) {
      const app = await Bunavel.create(AppModule);

      app.useWebSocketAdapter(new RedisWsAdapter(app.get(Redis), { channel }));
      apps.push(app);
      urls.push((await listenLocal(app)).url);
    }
  });
  afterAll(async () => {
    for (const app of apps) await app.close();
  });

  async function member(i: number, room: string, path = '/live'): Promise<WsTestClient> {
    const ws = await connectWs(new URL(path, urls[i]));

    expect(await ws.request('join', room)).toBe(true);

    return ws;
  }

  test('WsServer.to(room).emit() reaches members on both instances, once each', async () => {
    const a = await member(0, 'room');
    const b = await member(1, 'room');
    const outsider = await member(1, 'elsewhere');

    apps[0]!.get(WsServer).to('room').emit('news', { n: 1 });
    expect(await a.next('news')).toEqual({ event: 'news', data: { n: 1 } });
    expect(await b.next('news')).toEqual({ event: 'news', data: { n: 1 } });
    // The other way round too, and the sender's own instance gets it only once.
    apps[1]!.get(WsServer).to('room', 'news', { n: 2 });
    expect((await a.next('news')).data).toEqual({ n: 2 });
    expect((await b.next('news')).data).toEqual({ n: 2 });
    await Bun.sleep(50);
    expect(a.messages.filter((m) => m.event === 'news')).toHaveLength(2);
    expect(b.messages.filter((m) => m.event === 'news')).toHaveLength(2);
    expect(outsider.messages.filter((m) => m.event === 'news')).toHaveLength(0);

    for (const ws of [a, b, outsider]) await ws.close();
  });

  test("a client's broadcast reaches the room on the other instance, not the sender", async () => {
    const a = await member(0, 'room');
    const b = await member(1, 'room');

    a.send('say', 'hello');
    expect(await b.next('said')).toEqual({ event: 'said', data: 'hello' });
    await Bun.sleep(50);
    expect(a.messages.some((m) => m.event === 'said')).toBe(false);

    for (const ws of [a, b]) await ws.close();
  });

  test('namespaces stay apart across instances; emit() reaches every client', async () => {
    const live = await member(0, 'room');
    const other = await member(1, 'room', '/other');

    apps[1]!.get(WsServer).of('/other').to('room').emit('ns', 'other-only');
    expect((await other.next('ns')).data).toBe('other-only');
    apps[0]!.get(WsServer).emit('all', 1);
    expect((await live.next('all')).data).toBe(1);
    expect((await other.next('all')).data).toBe(1);
    await Bun.sleep(50);
    expect(live.messages.some((m) => m.event === 'ns')).toBe(false);

    for (const ws of [live, other]) await ws.close();
  });

  test('malformed messages on the channel are ignored with a warning', async () => {
    const warnings: string[] = [];
    const logger: PubSubLogger = { warn: (m) => warnings.push(m), error: () => {} };
    // Its own channel, so the apps' adapters don't see (and log) the bad message.
    const own = `${channel}:malformed`;
    const client = new RedisClient(REDIS_URL!);
    const adapter = new RedisWsAdapter(client, { channel: own, logger });
    const delivered: string[] = [];

    await adapter.open((topic) => delivered.push(topic));
    await client.publish(own, 'not an envelope');
    await client.publish(own, '{"x":1}\n{}');
    const start = Date.now();

    while (warnings.length === 0 && Date.now() - start < 2000) await Bun.sleep(5);

    while (warnings.length < 2 && Date.now() - start < 2000) await Bun.sleep(5);

    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/malformed/);
    expect(delivered).toEqual([]);
    await adapter.close();
    client.close();
  });

  test("a RedisModule client with idleTimeout: the adapter's subscriber doesn't drop when quiet", async () => {
    const own = `${channel}:idle`;

    @Module({ imports: [RedisModule.forRoot({ url: REDIS_URL!, idleTimeout: 100 })] })
    class IdleModule {}
    const app = await Bunavel.create(IdleModule);

    await app.init();
    const warnings: string[] = [];
    const logger: PubSubLogger = { warn: (m) => warnings.push(m), error: () => {} };
    const adapter = new RedisWsAdapter(app.get(Redis), { channel: own, logger });
    const delivered: string[] = [];

    await adapter.open((topic) => delivered.push(topic));
    const publisher = new RedisClient(REDIS_URL!);

    // Gaps longer than idleTimeout: a subscriber that inherited it would drop between them.
    for (let i = 0; i < 3; i++) {
      await Bun.sleep(250);
      await publisher.publish(own, `${JSON.stringify(['another-instance', `/live#${i}`, 0])}\n{}`);
    }

    const start = Date.now();

    while (delivered.length < 3 && Date.now() - start < 2000) await Bun.sleep(5);

    expect(delivered).toEqual(['/live#0', '/live#1', '/live#2']);
    expect(warnings).toEqual([]);
    await adapter.close();
    publisher.close();
    await app.close();
  });

  test('an adapter closed after a failed listen() opens again on the retry', async () => {
    const own = `${channel}:reopen`;
    const client = new RedisClient(REDIS_URL!);
    const adapter = new RedisWsAdapter(client, { channel: own });

    await adapter.open(() => {});
    await adapter.close();
    const delivered: string[] = [];

    await adapter.open((topic) => delivered.push(topic));
    const publisher = new RedisClient(REDIS_URL!);

    await publisher.publish(own, `${JSON.stringify(['another-instance', '/live#r', 0])}\n{}`);
    const start = Date.now();

    while (delivered.length === 0 && Date.now() - start < 2000) await Bun.sleep(5);

    expect(delivered).toEqual(['/live#r']);
    await adapter.close();
    publisher.close();
    client.close();
  });

  test('close() waits for publishes still in flight, so closing the client after it drops none', async () => {
    const own = `${channel}:flush`;
    const errors: string[] = [];
    const logger: PubSubLogger = { warn: () => {}, error: (m) => errors.push(m) };
    const client = new RedisClient(REDIS_URL!);
    const listener = new RedisClient(REDIS_URL!);
    const received: string[] = [];

    await listener.subscribe(own, (message) => received.push(message));
    const adapter = new RedisWsAdapter(client, { channel: own, logger });

    await adapter.open(() => {});

    // As at shutdown: handleDisconnect broadcasts, then the adapter and the app's client close.
    for (let i = 0; i < 20; i++) adapter.publish('/live#bye', `"${i}"`, false);

    await adapter.close();
    client.close();
    const start = Date.now();

    while (received.length < 20 && Date.now() - start < 2000) await Bun.sleep(5);

    expect(errors).toEqual([]);
    expect(received).toHaveLength(20);
    listener.close();
  });

  test('the adapter is set before listen()', () => {
    const adapter = new RedisWsAdapter(apps[0]!.get(Redis), { channel });

    expect(() => apps[0]!.useWebSocketAdapter(adapter)).toThrow(/before listen/);
    expect(() => new RedisWsAdapter(apps[0]!.get(Redis), { channel: '' })).toThrow(/non-empty/);
  });
});

test('close() waits for an unanswered publish only so long (Redis stopped replying)', async () => {
  // No connection is made: the adapter is never opened, and its last publish never settles.
  const adapter = new RedisWsAdapter(
    new RedisClient('redis://127.0.0.1:1', { autoReconnect: false }),
  );

  (adapter as unknown as { lastPublish: Promise<unknown> }).lastPublish = new Promise(() => {});
  const started = performance.now();

  await adapter.close();
  expect(performance.now() - started).toBeLessThan(3000);
}, 5000);
