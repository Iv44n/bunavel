/**
 * The MQTT transport across outages: lost connections, a broker that is down at startup,
 * and a client that doesn't reconnect. Needs TEST_MQTT_URL; outages go through a local TCP
 * proxy, so the broker itself stays up.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  EventPattern,
  MessagePattern,
  RpcConnectionError,
  Transport,
  createClient,
  type ClientProxy,
  type MicroserviceApplication,
  type MqttTransportOptions,
} from 'bunavel/microservices';
import { captureLogs, until } from './fixtures/microservices-helpers';
import { tcpProxy } from './fixtures/tcp-proxy';

const MQTT_URL = process.env.TEST_MQTT_URL;

if (process.env.TEST_REQUIRE_SERVICES && !MQTT_URL)
  throw new Error('TEST_MQTT_URL is required when TEST_REQUIRE_SERVICES is set');

const ns = `mr${crypto.randomUUID().slice(0, 8)}`;
const t = (name: string) => `${ns}/${name}`;
const events: unknown[] = [];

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
  @EventPattern(t('ev'))
  ev(n: unknown) {
    events.push(n);
  }
}
@Module({ controllers: [Svc] })
class SvcModule {}

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

async function proxy() {
  const { hostname, port } = new URL(MQTT_URL!);
  const p = await tcpProxy(hostname, Number(port || 1883));

  opened.push({ close: async () => p.stop() });

  return p;
}

function server(url: string, options: MqttTransportOptions = {}) {
  const logs = captureLogs();
  const ready = Bunavel.createMicroservice(SvcModule, {
    transport: Transport.MQTT,
    options: { url, reconnectPeriod: 100, ...options },
  }).then((app) => {
    app.logger = logs.logger;
    opened.push(app);

    return app;
  });

  return { ready, logs };
}

async function startServer(url: string, options: MqttTransportOptions = {}) {
  const { ready, logs } = server(url, options);
  const app: MicroserviceApplication = await ready;

  await app.listen();

  return { app, logs };
}

function client(url: string, options: MqttTransportOptions = {}, timeout?: number): ClientProxy {
  const c = createClient({
    transport: Transport.MQTT,
    options: { url, reconnectPeriod: 100, ...options },
    timeout,
  });

  opened.push(c);

  return c;
}

const errorOf = (p: PromiseLike<unknown>) =>
  Promise.resolve(p).then(
    () => undefined,
    (e: unknown) => e,
  );

describe.skipIf(!MQTT_URL)('MQTT transport resilience', () => {
  test('a lost connection: both sides reconnect, the server subscribes again', async () => {
    const p = await proxy();
    const { logs } = await startServer(p.url('mqtt'));
    const c = client(p.url('mqtt'));

    expect(await c.send(t('echo'), 1)).toBe(1);
    // A request already published when the connection drops may have lost its reply.
    const inFlight = errorOf(c.send(t('slow'), 300).toPromise());

    await Bun.sleep(50);
    p.drop();
    expect(await inFlight).toBeInstanceOf(RpcConnectionError);
    await until(() => logs.warnings.includes('MQTT: reconnected to the broker'), 5000);
    expect(logs.warnings).toContain('MQTT: lost the connection to the broker; reconnecting');
    await until(() => c.connected, 5000);
    // The server logs the reconnect at its CONNACK, a moment before `mqtt` has subscribed
    // again: a request published in between is lost (nobody listens yet). Retried until
    // the subscriptions are back.
    let answer: unknown;

    for (let i = 0; i < 20 && answer === undefined; i++)
      answer = await c.send(t('echo'), 2, { timeout: 250 }).then(
        (v) => v,
        () => undefined,
      );

    expect(answer).toBe(2);
    events.length = 0;
    await c.emit(t('ev'), 'after');
    await until(() => events.length === 1);
    expect(events).toEqual(['after']);
  }, 15_000);

  test('what a client sends while disconnected goes out after the reconnect, in order', async () => {
    const direct = await startServer(MQTT_URL!);

    expect(direct.app).toBeDefined();
    const p = await proxy();
    const c = client(p.url('mqtt'));

    await c.connect();
    p.stop();
    await until(() => !c.connected, 5000);
    events.length = 0;
    const reply = c.send(t('echo'), 'held').toPromise();
    const emitted = c.emit(t('ev'), 'held-event');

    await Bun.sleep(150);
    expect(await errorOf(c.connect())).toBeInstanceOf(RpcConnectionError);
    p.start();
    expect(await reply).toBe('held');
    await emitted;
    await until(() => events.length === 1);
    expect(events).toEqual(['held-event']);
  });

  test('a server keeps trying a broker that is down at startup, unless told to give up', async () => {
    const p = await proxy();

    p.stop();
    const limited = server(p.url('mqtt'), { maxConnectionAttempts: 2 });
    const error = await errorOf((await limited.ready).listen());

    expect(String(error)).toContain('MQTT: could not listen');
    const { ready, logs } = server(p.url('mqtt'));
    const app = await ready;
    let up = false;
    const listening = app.listen().then(() => (up = true));

    await Bun.sleep(300);
    expect(up).toBe(false);
    expect(logs.warnings.some((w) => w.includes('ECONNREFUSED'))).toBe(true);
    p.start();
    await listening;
    const c = client(MQTT_URL!);

    expect(await c.send(t('echo'), 'late')).toBe('late');
  });

  test('a client whose first connection fails rejects, and connects on the next use', async () => {
    const p = await proxy();

    p.stop();
    await startServer(MQTT_URL!);
    const c = client(p.url('mqtt'));
    const error = await errorOf(c.send(t('echo'), 1).toPromise());

    expect(error).toBeInstanceOf(RpcConnectionError);
    expect(String(error)).toContain('Could not connect to MQTT');
    expect(error).toBeInstanceOf(RpcConnectionError);
    p.start();
    expect(await c.send(t('echo'), 2)).toBe(2);
  });

  test('a client that does not reconnect starts over on its next use', async () => {
    const p = await proxy();

    await startServer(MQTT_URL!);
    const c = client(p.url('mqtt'), { reconnectPeriod: 0 });

    expect(await c.send(t('echo'), 1)).toBe(1);
    const inFlight = errorOf(c.send(t('slow'), 300).toPromise());

    await Bun.sleep(50);
    p.drop();
    expect(await inFlight).toBeInstanceOf(RpcConnectionError);
    await until(() => !c.connected);
    expect(await c.send(t('echo'), 3)).toBe(3);
  });

  test('closing a server that never connected stops it trying', async () => {
    const p = await proxy();

    p.stop();
    const { ready } = server(p.url('mqtt'));
    const app = await ready;
    const listening = errorOf(app.listen());

    await Bun.sleep(150);
    await app.close();
    expect(String(await listening)).toContain('MQTT: could not listen');
  });
});
