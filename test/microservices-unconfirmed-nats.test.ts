/**
 * The NATS client's `emit()`: by default it resolves once the event is handed to the
 * connection, without a flush; `confirm: true` waits for the server's flush. Needs
 * TEST_NATS_URL.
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
  type NatsTransportOptions,
} from 'bunavel/microservices';
import { captureLogs, until } from './fixtures/microservices-helpers';
import { FLOOD, KIB, proxyTo, rssGrowth, settledWithin } from './fixtures/unconfirmed-helpers';

const NATS_URL = process.env.TEST_NATS_URL;
const ns = `ucn${crypto.randomUUID().slice(0, 8)}`;
const events: unknown[] = [];

@Controller()
class Svc {
  @MessagePattern(`${ns}.sum`)
  sum(data: number[]) {
    return data.reduce((a, b) => a + b, 0);
  }
  @EventPattern(`${ns}.event`)
  event(data: unknown) {
    events.push(data);
  }
}
@Module({ controllers: [Svc] })
class SvcModule {}

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});

  events.length = 0;
});

const natsClient = (options: NatsTransportOptions = {}): ClientProxy => {
  const client = createClient({
    transport: Transport.NATS,
    options: { servers: NATS_URL, ...options },
  });

  opened.push(client);

  return client;
};

describe.skipIf(!NATS_URL)('NATS events, unconfirmed by default', () => {
  test('events arrive, in order; requests are answered', async () => {
    const app = await Bunavel.createMicroservice(SvcModule, {
      transport: Transport.NATS,
      options: { servers: NATS_URL },
    });

    app.logger = captureLogs().logger;
    opened.push(app);
    await app.listen();
    const client = natsClient();

    for (let i = 0; i < 100; i++) await client.emit(`${ns}.event`, i);

    await until(() => events.length === 100);
    expect(events).toEqual(Array.from({ length: 100 }, (_, i) => i));
    expect(await client.send(`${ns}.sum`, [1, 2])).toBe(3);
  });

  test('by default emit resolves without the server answering, until 1 MiB is unflushed', async () => {
    const proxy = await proxyTo(NATS_URL!, opened);
    // No `confirm`: the default.
    const unconfirmed = natsClient({ servers: proxy.url('nats') });
    const confirmed = natsClient({ servers: proxy.url('nats'), confirm: true });

    await unconfirmed.connect();
    await confirmed.connect();
    proxy.hold();
    // No PONG gets through: no flush can finish.
    await unconfirmed.emit(`${ns}.nobody`, 1);
    const waiting = confirmed.emit(`${ns}.nobody`, 2);

    expect(await settledWithin(waiting, 300)).toBe(false);
    // Past about 1 MiB since the last flush, events wait for one.
    const flood = Array.from({ length: 2048 }, () => unconfirmed.emit(`${ns}.nobody`, KIB));
    let settled = 0;

    for (const p of flood) void p.then(() => settled++);

    await Bun.sleep(100);
    expect(settled).toBeGreaterThan(500);
    expect(settled).toBeLessThan(flood.length);
    proxy.release();
    await Promise.all([waiting, ...flood]);
  });

  test('emit on a connection closed for good rejects at once', async () => {
    const proxy = await proxyTo(NATS_URL!, opened);
    const client = natsClient({ servers: proxy.url('nats'), maxReconnectAttempts: 0 });

    await client.connect();
    proxy.stop();
    await until(() => !client.connected);
    const started = Date.now();

    await expect(client.emit(`${ns}.event`, 1)).rejects.toBeInstanceOf(RpcConnectionError);
    // Not held for `holdTimeout`: nothing will reconnect.
    expect(Date.now() - started).toBeLessThan(5000);
  });

  for (const confirm of [true, false])
    test(`emits waiting on a flush settle when the client closes (confirm: ${confirm})`, async () => {
      const proxy = await proxyTo(NATS_URL!, opened);
      const client = natsClient({ servers: proxy.url('nats'), confirm });

      await client.connect();
      // No PONG gets through: the flush they wait for is never answered.
      proxy.hold();
      const emits = Array.from({ length: 1100 }, () => client.emit(`${ns}.nobody`, KIB));

      await Bun.sleep(50);
      await client.close();
      const outcomes = await Promise.race([
        Promise.allSettled(emits),
        Bun.sleep(2000).then(() => 'hung' as const),
      ]);

      expect(outcomes).not.toBe('hung');

      for (const outcome of outcomes as PromiseSettledResult<void>[])
        if (outcome.status === 'rejected')
          expect(outcome.reason).toBeInstanceOf(RpcConnectionError);
    });

  test('an emit started just before close() fails at once', async () => {
    const client = natsClient({ holdTimeout: 30_000 });

    await client.connect();
    const emit = client.emit(`${ns}.event`, 1);
    const closed = client.close();
    const started = Date.now();

    await expect(emit).rejects.toThrow('Client closed');
    expect(Date.now() - started).toBeLessThan(1000);
    await closed;
  });

  test(`a flood of ${FLOOD} events keeps memory bounded`, async () => {
    const client = natsClient();

    await client.connect();
    const growth = await rssGrowth(async () => {
      for (let i = 0; i < FLOOD; i++) await client.emit(`${ns}.nobody`, KIB);
    });

    // Without the pacing flushes, nats.js buffers it all: over 600 MiB. The bound leaves room for
    // what the rest of a full run allocates in this process meanwhile.
    expect(growth).toBeLessThan(256);
  }, 120_000);
});
