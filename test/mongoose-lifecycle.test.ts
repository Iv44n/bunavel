import { afterEach, describe, expect, test } from 'bun:test';
import mongoose, { type Connection } from 'mongoose';
import { Bunavel, Module, type Application, type Class } from 'bunavel';
import { MongooseModule, getConnectionToken } from 'bunavel/mongoose';
import { tcpProxy } from './fixtures/tcp-proxy';

/*
 * Connection lifecycle against a replica set: lazy background retries, and the cleanup of a
 * failed boot.
 *   TEST_MONGO_URL=mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true
 */
const MONGO_URL = process.env.TEST_MONGO_URL;

if (process.env.TEST_REQUIRE_SERVICES && !MONGO_URL)
  throw new Error('TEST_MONGO_URL is required when TEST_REQUIRE_SERVICES is set');

const apps: Application[] = [];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function boot(imports: unknown[]): Promise<Application> {
  @Module({ imports: imports as Class[] })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);

  return app;
}

/** Counts the process warnings about the lazy connection `name` while `fn` runs. */
async function warningsDuring(name: string, fn: () => Promise<void>): Promise<number> {
  let count = 0;

  const onWarning = (w: Error) => {
    if (w.message.includes(`lazy "${name}" connection`)) count++;
  };

  process.on('warning', onWarning);

  try {
    await fn();
    await sleep(0);
  } finally {
    process.off('warning', onWarning);
  }

  return count;
}

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

describe.skipIf(!MONGO_URL)('MongooseModule connection lifecycle (TEST_MONGO_URL)', () => {
  test('a lazy connection retries in the background, warning once, until it connects', async () => {
    const upstream = new URL(MONGO_URL!.replace('mongodb://', 'http://'));
    const proxy = await tcpProxy(upstream.hostname, Number(upstream.port));

    proxy.stop(); // the server is down at boot
    const uri = `mongodb://127.0.0.1:${proxy.port}/?directConnection=true`;
    let connection!: Connection;
    const warnings = await warningsDuring('late', async () => {
      const app = await boot([
        MongooseModule.forRoot(uri, {
          connectionName: 'late',
          lazyConnection: true,
          serverSelectionTimeoutMS: 50,
          retryDelay: 20,
        }),
      ]);

      connection = app.get(getConnectionToken('late'));
      await sleep(300); // several failed attempts
      proxy.start();

      for (let i = 0; i < 200 && connection.readyState !== 1; i++) await sleep(25);
    });

    expect(connection.readyState).toBe(1);
    expect(warnings).toBe(1);
    proxy.stop();
  });

  test('closing the app stops the background retries', async () => {
    let opens = 0;
    const app = await boot([
      MongooseModule.forRoot('mongodb://127.0.0.1:1/none', {
        lazyConnection: true,
        serverSelectionTimeoutMS: 20,
        retryDelay: 10,
        connectionFactory: (c) => {
          const openUri = c.openUri.bind(c);

          c.openUri = ((...args: Parameters<Connection['openUri']>) => {
            opens++;

            return openUri(...args);
          }) as Connection['openUri'];

          return c;
        },
      }),
    ]);

    await sleep(150);
    expect(opens).toBeGreaterThan(0);
    apps.pop();
    await app.close();
    const after = opens;

    await sleep(150);
    expect(opens).toBe(after);
  });

  test('a failing connection destroys the ones the app already opened', async () => {
    const opened: Connection[] = [];
    const track = (c: Connection) => (opened.push(c), c);

    await expect(
      boot([
        MongooseModule.forRoot(MONGO_URL!, { dbName: 'bunavel_boot', connectionFactory: track }),
        MongooseModule.forRoot('mongodb://127.0.0.1:1/none', {
          connectionName: 'broken',
          serverSelectionTimeoutMS: 50,
          connectionFactory: track,
        }),
      ]),
    ).rejects.toThrow(/"broken" connection/);
    expect(opened.length).toBe(2);

    for (const c of opened) {
      expect(c.readyState).toBe(0);
      expect(mongoose.connections).not.toContain(c);
    }
  });
});
