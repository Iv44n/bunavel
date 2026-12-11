/**
 * Gateway edges: a message sent just before its client went away, a streamed item Bun drops,
 * message ids, stray method-level enhancers, namespaces by path, and the adapter's place in
 * listen().
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  CancelOnDisconnect,
  Module,
  UseGuards,
  type Application,
  type Class,
} from 'bunavel';
import { connectWs } from 'bunavel/testing';
import {
  SubscribeMessage,
  WebSocketGateway,
  WsServer,
  type WsAdapter,
  type WsClient,
  type WsCtx,
} from 'bunavel/ws';
import { listenLocal, LOOPBACK } from './fixtures/listen';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function create(gateway: Class) {
  @Module({ providers: [gateway] })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);

  return app;
}

async function boot(gateway: Class) {
  const app = await create(gateway);

  return { app, url: (await listenLocal(app)).url };
}

async function until(fn: () => boolean, ms = 2000): Promise<void> {
  for (const end = Date.now() + ms; !fn(); await Bun.sleep(5))
    if (Date.now() > end) throw new Error('timed out waiting for condition');
}

const slowGuard = { canActivate: () => Bun.sleep(30).then(() => true) };

describe('a message sent just before the client went away', () => {
  test('is still handled by default (the close is ignored at checkpoints)', async () => {
    const handled: string[] = [];

    @WebSocketGateway('/late', { origin: '*' })
    class G {
      @SubscribeMessage('save')
      @UseGuards(slowGuard)
      save(ctx: WsCtx) {
        handled.push(ctx.data as string);
      }
    }
    const { url } = await boot(G);
    const ws = await connectWs(new URL('/late', url));

    ws.send('save', 'kept');
    await ws.close();
    await until(() => handled.length === 1);
    expect(handled).toEqual(['kept']);
  });

  test('stops at the next checkpoint under @CancelOnDisconnect()', async () => {
    const handled: string[] = [];
    let guarded = 0;

    @WebSocketGateway('/late', { origin: '*' })
    class G {
      @SubscribeMessage('save')
      @CancelOnDisconnect()
      @UseGuards({ canActivate: () => Bun.sleep(30).then(() => ++guarded > 0) })
      save(ctx: WsCtx) {
        handled.push(ctx.data as string);
      }
    }
    const { url } = await boot(G);
    const ws = await connectWs(new URL('/late', url));

    ws.send('save', 'dropped');
    await ws.close();
    await until(() => guarded === 1);
    await Bun.sleep(20);
    expect(handled).toEqual([]);
  });
});

describe('streams', () => {
  test('an item Bun drops (other sends filled the queue) is sent again once it drains', async () => {
    const CHUNK = 'x'.repeat(16 * 1024);

    @WebSocketGateway('/stream', { origin: '*', backpressureLimit: 64 * 1024 })
    class G {
      @SubscribeMessage('crowded')
      async *crowded(ctx: WsCtx) {
        for (let i = 0; i < 3; i++) {
          // Other traffic past the limit: the client reads nothing during this loop.
          let sends = 0;

          while (ctx.client.send('noise', CHUNK) !== 0)
            if (++sends > 10_000) throw new Error('no drop');

          yield i;
        }
      }
    }
    const { url } = await boot(G);
    const ws = await connectWs(new URL('/stream', url));
    const items: unknown[] = [];

    for await (const item of ws.stream('crowded')) items.push(item);

    expect(items).toEqual([0, 1, 2]);
    await ws.close();
  });
});

describe('message ids', () => {
  test('null is no id; a bad id gets an exception saying what is wrong', async () => {
    @WebSocketGateway('/ids', { origin: '*' })
    class G {
      @SubscribeMessage('echo')
      echo(ctx: WsCtx) {
        return ctx.data;
      }
    }
    const { url } = await boot(G);
    const ws = await connectWs(new URL('/ids', url));

    ws.raw.send(JSON.stringify({ event: 'echo', data: 1, id: null }));
    expect(await ws.next()).toEqual({ event: 'echo', data: 1 });
    const bad = {
      event: 'exception',
      data: {
        status: 'error',
        message: '"id" must be a string of up to 128 characters or a finite number',
      },
    };

    ws.raw.send(JSON.stringify({ event: 'echo', id: { no: 1 } }));
    expect(await ws.next()).toEqual(bad);
    ws.raw.send(JSON.stringify({ event: 'echo', id: 'x'.repeat(129) }));
    expect(await ws.next()).toEqual(bad);
    await ws.close();
  });
});

test('a method-level enhancer on a method that is no message handler fails at startup', async () => {
  @WebSocketGateway('/stray', { origin: '*' })
  class G {
    @UseGuards({ canActivate: () => true })
    handleConnection(_client: WsClient) {}

    @SubscribeMessage('x')
    x() {}
  }
  const app = await create(G);

  expect(() => app.routes()).toThrow(
    /G\.handleConnection: method-level @UseGuards\(\) only applies to @SubscribeMessage handlers/,
  );
});

describe('WsServer.of()', () => {
  @WebSocketGateway('chat', { origin: '*' })
  class Chat {
    @SubscribeMessage('x')
    x() {}
  }

  test('normalises the path, and refuses one no gateway serves once listening', async () => {
    const app = await create(Chat);
    const ws = app.get(WsServer);

    // Before listening an unknown path isn't kept.
    expect(ws.of('/nope')).not.toBe(ws.of('/nope'));
    await listenLocal(app);
    expect(ws.of('chat')).toBe(ws.of('/chat/'));
    expect(ws.of('chat')).toBe(ws.of('/chat'));
    expect(ws.of('/chat').path).toBe('/chat');
    expect(() => ws.of('/nope')).toThrow(/no gateway serves \/nope \(gateways: \/chat\)/);
  });
});

describe('the WebSocket adapter in listen()', () => {
  @WebSocketGateway('/a', { origin: '*' })
  class A {
    @SubscribeMessage('x')
    x() {}
  }

  const freePort = () => {
    const probe = Bun.serve({ port: 0, hostname: LOOPBACK, fetch: () => new Response() });
    const port = probe.port!;

    void probe.stop(true);

    return port;
  };

  test('opens before the server accepts, and a failed open leaves no bound port', async () => {
    const port = freePort();
    let acceptedDuringOpen: boolean | undefined;
    const app = await create(A);
    const failing: WsAdapter = {
      async open() {
        acceptedDuringOpen = await fetch(`http://${LOOPBACK}:${port}/`).then(
          () => true,
          () => false,
        );
        throw new Error('adapter down');
      },
      publish() {},
      close: async () => {},
    };

    app.useWebSocketAdapter(failing);
    await expect(listenLocal(app, { port })).rejects.toThrow('adapter down');
    expect(acceptedDuringOpen).toBe(false);
    // The port is free again: nothing was bound.
    const other = Bun.serve({ port, hostname: LOOPBACK, fetch: () => new Response('ok') });

    expect(await (await fetch(`http://${LOOPBACK}:${port}/`)).text()).toBe('ok');
    await other.stop(true);
  });

  test('useWebSocketAdapter() after listen() throws, even without an adapter set before', async () => {
    const { app } = await boot(A);
    const adapter: WsAdapter = { open: async () => {}, publish() {}, close: async () => {} };

    expect(() => app.useWebSocketAdapter(adapter)).toThrow(/before listen/);
  });
});
