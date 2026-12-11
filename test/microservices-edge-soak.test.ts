// Soak: many requests and many connections, watching memory and connection counts. Slow, so
// it runs only with TEST_SOAK=1. Over TCP, in-process and Redis: NATS and RabbitMQ multiplex
// every request on one broker connection, so their memory under load is the broker client's.
// Run it alone: the Redis connection count is server-wide. Each run leaves a few thousand
// sockets in TIME_WAIT (for about 30s on macOS, whose ephemeral port range is 16,384), so
// many runs back to back can exhaust the ports (EADDRNOTAVAIL): leave a pause between them.
import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Controller, Module } from 'bunavel';
import { createClient, MessagePattern } from 'bunavel/microservices';
import {
  clientOptions,
  closeEdge,
  inBatches,
  p,
  REDIS_URL,
  startOver,
  track,
  CORE_TRANSPORTS,
  waitFor,
  type TransportName,
} from './fixtures/microservices-edge';

afterEach(closeEdge);

const SOAK = Boolean(process.env.TEST_SOAK);

@Controller()
class Soak {
  @MessagePattern(p('echo'))
  echo(data: unknown) {
    return data;
  }
}
@Module({ controllers: [Soak] })
class SoakModule {}

function rssMb(): number {
  Bun.gc(true);

  return process.memoryUsage().rss / 1024 / 1024;
}

/**
 * Connections the server holds (TCP sockets, in-process links), or Redis clients connected
 * (asked on `admin`, one connection for the whole test).
 */
async function connections(
  transport: TransportName,
  app: { transport: unknown },
  admin: RedisClient | undefined,
): Promise<number> {
  if (!admin) return (app.transport as { connections: number }).connections;

  const list = (await admin.send('CLIENT', ['LIST'])) as string;

  return list.trim().split('\n').length - 1; // minus the admin connection
}

describe.skipIf(!SOAK).each(CORE_TRANSPORTS)('%s soak', (transport) => {
  test('100,000 requests on one client: memory stays flat', async () => {
    const { client } = await startOver(transport, SoakModule);
    const c = client(30_000);

    const batch = async (from: number) => {
      const out = await Promise.all(
        Array.from({ length: 1000 }, (_, i) => c.send<number>(p('echo'), from + i)),
      );

      if (out[999] !== from + 999) throw new Error(`bad reply at ${from}`);
    };

    for (let i = 0; i < 10_000; i += 1000) await batch(i); // warm up

    const before = rssMb();

    for (let i = 0; i < 100_000; i += 1000) await batch(i);

    const growth = rssMb() - before;

    console.log(`${transport}: RSS grew ${growth.toFixed(1)} MB over 100k requests`);
    expect(growth).toBeLessThan(64);
  }, 120_000);

  test('a reconnect storm: 50 clients connecting, calling and closing 10 times each', async () => {
    const { app } = await startOver(transport, SoakModule);
    const target = { port: app.port, bus: (app.transport as { bus?: string }).bus };
    const admin = transport === 'REDIS' ? new RedisClient(REDIS_URL) : undefined;

    if (admin) track({ close: async () => admin.close() });

    const baseline = await connections(transport, app, admin);
    const before = rssMb();

    await Promise.all(
      Array.from({ length: 50 }, async (_, worker) => {
        for (let round = 0; round < 10; round++) {
          const c = createClient({ ...clientOptions(transport, target), timeout: 10_000 });

          if ((await c.send(p('echo'), worker)) !== worker) throw new Error('bad reply');

          await c.close();
        }
      }),
    );
    await waitFor(
      async () => (await connections(transport, app, admin)) <= baseline,
      10_000,
      'the connections to close',
      100,
    );
    const growth = rssMb() - before;

    console.log(`${transport}: RSS grew ${growth.toFixed(1)} MB over 500 reconnects`);
    expect(growth).toBeLessThan(64);
  }, 120_000);
});

describe.skipIf(!SOAK)('TCP soak', () => {
  test('1,000 idle connections: a client is still served, and close() ends them all', async () => {
    const { app, client } = await startOver('TCP', SoakModule);
    let closed = 0;

    await inBatches(1000, () =>
      Bun.connect({
        hostname: '127.0.0.1',
        port: app.port!,
        socket: { data() {}, close: () => void closed++ },
      }),
    );
    const server = app.transport as unknown as { connections: number };

    await waitFor(() => server.connections === 1000, 10_000);
    expect(await client(5000).send(p('echo'), 'served')).toBe('served');
    await app.close();
    await waitFor(() => closed === 1000, 10_000);
    expect(server.connections).toBe(0);
  }, 60_000);
});
