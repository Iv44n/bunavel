/**
 * The MQTT transport's lifecycle: reply subscriptions, cancelled requests, queued events at
 * close, refused reconnects, listen() retries and races, and bounded closes. Needs
 * TEST_MQTT_URL; some cases use a fake broker on a local port.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Controller, Module } from 'bunavel';
import {
  MessagePattern,
  MqttRecordBuilder,
  RpcConnectionError,
  createClient,
  type MqttTransportOptions,
} from 'bunavel/microservices';
import { MqttClientTransport, MqttServerTransport } from 'bunavel/microservices/mqtt';
import { until } from './fixtures/microservices-helpers';
import {
  MQTT_URL,
  brokerProxy,
  closeOpened,
  collect,
  errorOf,
  fakeBroker,
  mqttServer,
  namespace,
  silentBroker,
  raw,
  startMqtt,
  track,
} from './fixtures/mqtt-helpers';

const { t } = namespace('ml');

@Controller()
class Svc {
  @MessagePattern(t('echo'))
  echo(n: unknown) {
    return n;
  }
  @MessagePattern(t('slow'))
  async slow(ms: number) {
    await Bun.sleep(ms);

    return ms;
  }
}
@Module({ controllers: [Svc] })
class SvcModule {}

afterEach(closeOpened);

/**
 * A client whose transport (and so its `mqtt` client) the test can reach. On the 'nest' wire:
 * these cases are about its per-pattern reply topics.
 */
function client(options: MqttTransportOptions = {}, timeout?: number) {
  const transport = new MqttClientTransport(
    { url: MQTT_URL, reconnectPeriod: 100, ...options },
    { wire: 'nest' },
  );
  const proxy = track(createClient({ customClass: () => transport, timeout }));
  /** The packets sent and received, by command, in order. */
  const packets: string[] = [];

  const watch = async () => {
    await proxy.connect();
    const inner = transport.unwrap() as unknown as {
      on(event: string, fn: (p: { cmd: string }) => void): void;
    };

    inner.on('packetsend', (p) => packets.push(`>${p.cmd}`));
    inner.on('packetreceive', (p) => packets.push(`<${p.cmd}`));
  };

  return { proxy, transport, packets, watch };
}

const within = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, Bun.sleep(ms).then(() => 'HUNG' as const)]);

describe.skipIf(!MQTT_URL)('MQTT transport lifecycle', () => {
  test('a reply topic is subscribed once, before the request, and unsubscribed once idle', async () => {
    await startMqtt(SvcModule);
    const c = client({ replyTopicIdleTimeout: 200 });

    await c.watch();
    expect(await c.proxy.send(t('echo'), 0)).toBe(0);
    // The request went out only once the broker acknowledged the reply subscription.
    expect(c.packets.slice(0, 3)).toEqual(['>subscribe', '<suback', '>publish']);
    const started = performance.now();

    for (let i = 1; i <= 200; i++) expect(await c.proxy.send(t('echo'), i)).toBe(i);

    const perSecond = 200 / ((performance.now() - started) / 1000);

    // Back-to-back requests reuse the subscription: no SUBSCRIBE / UNSUBSCRIBE each time.
    expect(c.packets.filter((p) => p === '>subscribe').length).toBe(1);
    expect(c.packets.filter((p) => p === '>unsubscribe').length).toBe(0);
    expect(perSecond).toBeGreaterThan(200);
    await until(() => c.packets.includes('>unsubscribe'), 2000);
    expect(c.packets.filter((p) => p === '>unsubscribe').length).toBe(1);
  });

  test('by default a reply topic stays subscribed between requests', async () => {
    await startMqtt(SvcModule);
    const c = client();

    await c.watch();
    expect(await c.proxy.send(t('echo'), 1)).toBe(1);
    await Bun.sleep(50);
    expect(await c.proxy.send(t('echo'), 2)).toBe(2);
    expect(c.packets.filter((p) => p === '>subscribe').length).toBe(1);
    expect(c.packets).not.toContain('>unsubscribe');
  });

  test('a reply topic stays subscribed while a request waits on it', async () => {
    await startMqtt(SvcModule);
    const c = client({ replyTopicIdleTimeout: 1 });

    await c.proxy.connect();
    // Two on one topic: the first done doesn't unsubscribe the other's.
    const slow = c.proxy.send(t('slow'), 300).toPromise();

    await Bun.sleep(30);
    const quick = c.proxy.send(t('slow'), 1).toPromise();

    expect(await quick).toBe(1);
    expect(await slow).toBe(300);
    // A request made while the idle timer runs keeps the topic subscribed.
    const idle = client({ replyTopicIdleTimeout: 100 });

    expect(await idle.proxy.send(t('slow'), 1)).toBe(1);
    await Bun.sleep(20);
    expect(await idle.proxy.send(t('slow'), 300)).toBe(300);
  });

  test('a client that gives up its connection leaves its reply topics alone', async () => {
    await startMqtt(SvcModule);
    const p = await brokerProxy();
    const c = client({ url: p.url('mqtt'), reconnectPeriod: 0, replyTopicIdleTimeout: 50 });

    await c.proxy.connect();
    expect(await c.proxy.send(t('echo'), 1)).toBe(1);
    const inner = c.transport.unwrap() as unknown as {
      unsubscribe: (...args: unknown[]) => unknown;
    };
    let unsubscribed = 0;

    inner.unsubscribe = () => void unsubscribed++;
    p.drop();
    await until(() => !c.proxy.connected);
    await Bun.sleep(150);
    // Its idle timers went with the connection: nothing is unsubscribed on a dead client.
    expect(unsubscribed).toBe(0);
  });

  test('a QoS 1 request the client sends again after a lost connection is answered', async () => {
    await startMqtt(SvcModule, { protocolVersion: 4 });
    const p = await brokerProxy();
    const c = client({ url: p.url('mqtt') }, 2500);

    await c.proxy.connect();
    const outcomes: Record<string, number> = {};

    for (let i = 0; i < 24; i++) {
      await until(() => c.proxy.connected, 3000);
      const reply = c.proxy
        .send(t('slow'), new MqttRecordBuilder(20).setQoS(1).build())
        .toPromise()
        .then(
          () => 'ok',
          (e: unknown) => (e as Error).name,
        );
      const delay = i % 6;

      if (delay === 1) await Promise.resolve();
      else if (delay > 1) await Bun.sleep(delay - 2);

      p.drop();
      const outcome = await reply;

      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    }

    // Answered, or failed as a reply that may be lost: never left to time out.
    expect(outcomes.RpcTimeoutError).toBeUndefined();
  });

  test('close() is bounded when the broker goes silent and never closes the connection', async () => {
    const c = client({ url: silentBroker() });

    await c.proxy.connect();
    void c.proxy.emit('x', new MqttRecordBuilder(1).setQoS(1).build()).catch(() => {});
    await Bun.sleep(50);
    const started = performance.now();

    expect(await within(c.proxy.close(), 4000)).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(2500);
  });

  test('a request cancelled before its reply topic is retained releases nothing', async () => {
    await startMqtt(SvcModule);
    // Unsubscribed as soon as no request waits on it, so a wrong release would show.
    const c = client({ replyTopicIdleTimeout: 1 });

    await c.proxy.connect();
    const first = c.proxy.send(t('slow'), 300).toPromise();

    await Bun.sleep(50);
    const abort = new AbortController();
    const cancelled = errorOf(c.proxy.send(t('slow'), 1, { signal: abort.signal }).toPromise());

    abort.abort(new Error('aborted'));
    expect(String(await cancelled)).toContain('aborted');
    // The first request's reply topic is still subscribed: its reply arrives.
    expect(await first).toBe(300);
  });

  test('close() rejects events still queued for a reconnect', async () => {
    const p = await brokerProxy();
    const c = client({ url: p.url('mqtt') });

    await c.proxy.connect();
    p.stop();
    await until(() => !c.proxy.connected, 3000);
    const qos0 = errorOf(c.proxy.emit(t('ev'), 1));
    const qos1 = errorOf(c.proxy.emit(t('ev'), new MqttRecordBuilder(1).setQoS(1).build()));

    await Bun.sleep(50);
    expect(await within(c.proxy.close(), 2000)).toBeUndefined();
    expect(await qos0).toBeInstanceOf(RpcConnectionError);
    expect(await qos1).toBeInstanceOf(RpcConnectionError);
  });

  test('an unacknowledged event fails when a client that does not reconnect loses its connection', async () => {
    // A broker that never acknowledges a QoS 1 PUBLISH.
    const broker = fakeBroker(() => 0);
    const c = client({ url: broker.url, reconnectPeriod: 0 });

    await c.proxy.connect();
    const pending = errorOf(c.proxy.emit('x', new MqttRecordBuilder(1).setQoS(1).build()));

    await Bun.sleep(50);
    broker.drop();
    expect(await within(pending, 2000)).toBeInstanceOf(RpcConnectionError);
  });

  test('close() waits a bounded time for unacknowledged messages', async () => {
    const broker = fakeBroker(() => 0);
    const c = client({ url: broker.url });

    await c.proxy.connect();
    const pending = errorOf(c.proxy.emit('x', new MqttRecordBuilder(1).setQoS(1).build()));

    await Bun.sleep(50);
    const started = performance.now();

    expect(await within(c.proxy.close(), 3000)).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(2000);
    expect(await pending).toBeInstanceOf(RpcConnectionError);
  });

  test('a client keeps reconnecting after the broker refuses a reconnect', async () => {
    // The second CONNECT is refused (5: not authorized), the third accepted.
    const broker = fakeBroker((n) => (n === 2 ? 5 : 0));
    const c = client({ url: broker.url });
    const errors: unknown[] = [];
    const log = console.error;

    console.error = (...args: unknown[]) => void errors.push(args);

    try {
      await c.proxy.connect();
      broker.drop();
      await until(() => broker.connects >= 3 && c.proxy.connected, 3000);
    } finally {
      console.error = log;
    }

    expect(String(errors[0])).toContain('Connection refused');
  });

  test('close() during a first connection gives it up at once', async () => {
    // Accepts connections and never answers CONNECT.
    const silent = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: { data() {} },
    });

    track({ close: async () => void silent.stop(true) });
    const c = client({ url: `mqtt://127.0.0.1:${silent.port}` });
    const connecting = errorOf(c.proxy.connect());

    await Bun.sleep(50);
    const started = performance.now();

    await c.proxy.close();
    expect(performance.now() - started).toBeLessThan(500);
    expect(await within(connecting, 1000)).toBeInstanceOf(RpcConnectionError);
  });

  test('a server whose listen() failed listens on a retry', async () => {
    const p = await brokerProxy();

    p.stop();
    const { app } = await mqttServer(SvcModule, { url: p.url('mqtt'), maxConnectionAttempts: 1 });

    expect(String(await errorOf(app.listen()))).toContain('MQTT: could not listen');
    p.start();
    await app.listen();
    const peer = await raw();
    const replies = await collect(peer, `${t('echo')}/reply`);

    await peer.publishAsync(t('echo'), JSON.stringify({ pattern: 'x', data: 7, id: 'r' }));
    await until(() => replies.length === 1);
    expect(replies[0]!.value).toEqual({ response: 7, isDisposed: true, id: 'r' });
  });

  test('without reconnects, listen() rejects on the first failure and a lost connection is logged', async () => {
    const p = await brokerProxy();

    p.stop();
    const down = await mqttServer(SvcModule, { url: p.url('mqtt'), reconnectPeriod: 0 });

    expect(String(await within(errorOf(down.app.listen()), 3000))).toContain(
      'MQTT: could not listen',
    );
    p.start();
    const { app, logs } = await mqttServer(SvcModule, { url: p.url('mqtt'), reconnectPeriod: 0 });

    await app.listen();
    p.drop();
    await until(() => logs.errors.length > 0, 3000);
    expect(logs.errors[0]!.message).toContain('closed for good');
    expect(logs.warnings).toContain('MQTT: lost the connection to the broker; reconnecting');
  });

  test('close() in the same tick as listen(), the broker down, settles both', async () => {
    const p = await brokerProxy();

    p.stop();
    const { app } = await mqttServer(SvcModule, { url: p.url('mqtt') });
    const listening = errorOf(app.listen());
    const closing = app.close();

    expect(await within(closing, 2000)).toBeUndefined();
    expect(String(await within(listening, 2000))).toContain('MQTT: could not listen');
    // The transport itself, closed before its client even exists.
    const transport = new MqttServerTransport({ url: p.url('mqtt') }, { error() {}, warn() {} });
    const started = errorOf(transport.listen({ dispatch() {} }, []));
    const closed = transport.close();

    expect(await within(closed, 2000)).toBeUndefined();
    expect(String(await within(started, 2000))).toContain('closed while starting');
  });

  test('draining unsubscribes first: a request sent meanwhile is not delivered', async () => {
    const { app } = await startMqtt(SvcModule);
    const peer = await raw();
    const slowReplies = await collect(peer, `${t('slow')}/reply`);
    const echoReplies = await collect(peer, `${t('echo')}/reply`);

    await peer.publishAsync(t('slow'), JSON.stringify({ pattern: 'x', data: 300, id: 's' }));
    await Bun.sleep(50);
    const closing = app.close();

    await Bun.sleep(50);
    await peer.publishAsync(t('echo'), JSON.stringify({ pattern: 'x', data: 1, id: 'e' }));
    await closing;
    await Bun.sleep(100);
    expect(slowReplies.map((r) => r.value)).toEqual([{ response: 300, isDisposed: true, id: 's' }]);
    // Subscribed still, the server would have answered "shutting down".
    expect(echoReplies).toEqual([]);
  });
});
