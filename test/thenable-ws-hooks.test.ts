// A gateway's handleDisconnect and handleDrain returning a non-native thenable: it is run (a
// lazy one would otherwise never start), and a request-scoped connection's scope ends only
// once handleDisconnect's thenable settles.
import { afterEach, expect, test } from 'bun:test';
import {
  Bunavel,
  Injectable,
  Module,
  Scope,
  inject,
  type Application,
  type OnRequestDestroy,
} from 'bunavel';
import { connectWs } from 'bunavel/testing';
import { SubscribeMessage, WebSocketGateway, type WsClient, type WsCtx } from 'bunavel/ws';
import { listenLocal } from './fixtures/listen';
import { lazy, type Lazy } from './fixtures/thenable';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function serve(providers: Function[]): Promise<URL> {
  @Module({ providers: providers as never[] })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);

  return (await listenLocal(app)).url;
}

async function until(check: () => boolean, ms = 3000): Promise<void> {
  for (const end = Date.now() + ms; !check(); await Bun.sleep(5)) {
    if (Date.now() > end) throw new Error('timed out');
  }
}

const log: string[] = [];

@Injectable({ scope: Scope.REQUEST })
class PerConnection implements OnRequestDestroy {
  onRequestDestroy() {
    log.push('scope ended');
  }
}

test("handleDisconnect's thenable runs, and the connection's scope ends after it settles", async () => {
  log.length = 0;

  @WebSocketGateway('/bye', { origin: '*' })
  class G {
    private readonly per = inject(PerConnection);

    handleDisconnect() {
      void this.per;

      return lazy(async () => {
        log.push('disconnect started');
        await Bun.sleep(20);
        log.push('disconnect done');
      });
    }

    @SubscribeMessage('ping')
    ping() {
      return 'pong';
    }
  }

  const ws = await connectWs(new URL('/bye', await serve([G, PerConnection])));

  expect(await ws.request('ping')).toBe('pong');
  await ws.close();
  await until(() => log.includes('scope ended'));
  expect(log).toEqual(['disconnect started', 'disconnect done', 'scope ended']);
});

test("handleDrain's thenable runs once the queue drains", async () => {
  const clients: WsClient[] = [];
  const drains: Lazy<void>[] = [];

  @WebSocketGateway('/drain', { origin: '*', backpressureLimit: 64 * 1024 })
  class G {
    handleConnection(client: WsClient) {
      clients.push(client);
    }

    handleDrain() {
      const hook = lazy(() => undefined);

      drains.push(hook);

      return hook;
    }

    @SubscribeMessage('noop')
    noop(_ctx: WsCtx) {}
  }

  const url = new URL('/drain', await serve([G]));

  url.protocol = 'ws:';
  const socket = new WebSocket(url);

  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  await until(() => clients.length === 1);
  const client = clients[0]!;
  const chunk = 'x'.repeat(16 * 1024);

  // The client stops reading, so the server's sends back up until one is queued (-1).
  socket.pause();

  for (let i = 0; client.send('chunk', chunk) !== -1; i++) {
    if (i > 10_000) throw new Error('never backed up');

    if (i % 20 === 0) await Bun.sleep(1);
  }

  socket.resume();
  await until(() => drains.length > 0 && drains.every((d) => d.calls === 1));
  socket.close();
});
