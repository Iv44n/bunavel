// Shutdown waits for the gateways' handleDisconnect hooks (the server closes the sockets) before
// onApplicationShutdown hooks close what those hooks use, bounded by shutdownTimeout.
import { expect, spyOn, test } from 'bun:test';
import { Bunavel, Injectable, Module, inject, type OnApplicationShutdown } from 'bunavel';
import { connectWs } from 'bunavel/testing';
import { SubscribeMessage, WebSocketGateway } from 'bunavel/ws';
import { listenLocal } from './fixtures/listen';

const log: string[] = [];

/** Stands for a client (Redis, a database) that onApplicationShutdown closes. */
@Injectable()
class Store implements OnApplicationShutdown {
  open = true;

  async write(entry: string) {
    await Bun.sleep(40);

    log.push(this.open ? entry : `${entry} after close`);
  }

  onApplicationShutdown() {
    this.open = false;
    log.push('store closed');
  }
}

let hang = false;

@WebSocketGateway('/presence', { origin: '*' })
class Presence {
  private readonly store = inject(Store);

  async handleDisconnect() {
    if (hang) return new Promise(() => {});

    await this.store.write('offline');
  }

  @SubscribeMessage('ping')
  ping() {
    return 'pong';
  }
}

@Module({ providers: [Store, Presence] })
class AppModule {}

async function start() {
  const app = await Bunavel.create(AppModule);
  const ws = await connectWs(new URL('/presence', (await listenLocal(app)).url));

  expect(await ws.request('ping')).toBe('pong');

  return app;
}

test('close() waits for handleDisconnect before onApplicationShutdown hooks', async () => {
  log.length = 0;
  hang = false;
  const app = await start();

  await app.close();
  expect(log).toEqual(['offline', 'store closed']);
});

test('a handleDisconnect that never settles holds close() only until shutdownTimeout', async () => {
  log.length = 0;
  hang = true;
  const app = await start();
  const errors: unknown[] = [];
  const error = spyOn(console, 'error').mockImplementation((message) => void errors.push(message));

  app.shutdownTimeout = 200;
  const started = performance.now();

  try {
    await app.close();
  } finally {
    error.mockRestore();
  }

  expect(performance.now() - started).toBeLessThan(1000);
  expect(log).toEqual(['store closed']);
  expect(String(errors[0])).toContain('handleDisconnect hooks still running');
});

test('shutdownTimeout 0 does not wait for handleDisconnect, and says nothing about it', async () => {
  log.length = 0;
  hang = true;
  const app = await start();
  const errors: unknown[] = [];
  const error = spyOn(console, 'error').mockImplementation((message) => void errors.push(message));

  app.shutdownTimeout = 0;

  try {
    await app.close();
  } finally {
    error.mockRestore();
  }

  expect(log).toEqual(['store closed']);
  expect(errors.filter((e) => String(e).includes('handleDisconnect'))).toEqual([]);
});
