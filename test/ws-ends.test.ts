/**
 * How gateway messages end in the corners: a failing stream a filter answers, an exception
 * JSON can't encode, a filter that returns an HTTP Response, a handler that closes its own
 * connection, drained() with nothing queued, and timers when Bun.serve can't start.
 */
import { afterEach, expect, spyOn, test } from 'bun:test';
import {
  Bunavel,
  currentCall,
  inject,
  Injectable,
  Module,
  Scope,
  UseFilters,
  type Application,
  type Class,
  type OnRequestDestroy,
} from 'bunavel';
import { connectWs, WsTestError } from 'bunavel/testing';
import {
  SubscribeMessage,
  WebSocketGateway,
  WsException,
  type WsClient,
  type WsCtx,
} from 'bunavel/ws';
import { listenLocal, LOOPBACK } from './fixtures/listen';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function boot(gateway: Class, providers: Class[] = []) {
  @Module({ providers: [gateway, ...providers] })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);

  return { app };
}

async function serve(gateway: Class, providers: Class[] = []) {
  const { app } = await boot(gateway, providers);

  return (await listenLocal(app)).url;
}

async function until(fn: () => boolean, ms = 2000): Promise<void> {
  for (const end = Date.now() + ms; !fn(); await Bun.sleep(5))
    if (Date.now() > end) throw new Error('timed out waiting for condition');
}

test("a failing stream a filter answers ends: the filter's value, then the end marker", async () => {
  const recover = { catch: () => 'recovered' };

  @WebSocketGateway('/s', { origin: '*' })
  class G {
    @SubscribeMessage('s')
    @UseFilters(recover)
    async *s() {
      yield 1;
      throw new Error('midway');
    }
  }
  const url = await serve(G);
  const ws = await connectWs(new URL('/s', url));
  const items: unknown[] = [];

  for await (const item of ws.stream('s')) items.push(item);

  expect(items).toEqual([1, 'recovered']);
  await ws.close();
});

test("an exception JSON can't encode is answered Internal server error, with the id", async () => {
  const errors = spyOn(console, 'error').mockImplementation(() => {});

  try {
    @WebSocketGateway('/x', { origin: '*' })
    class G {
      @SubscribeMessage('big')
      big() {
        throw new WsException({ message: 'no', amount: 10n });
      }
    }
    const url = await serve(G);
    const ws = await connectWs(new URL('/x', url));
    const refused = await ws.request('big').catch((e: unknown) => e);

    expect((refused as WsTestError).payload).toEqual({
      status: 'error',
      message: 'Internal server error',
    });
    expect(errors).toHaveBeenCalled();
    await ws.close();
  } finally {
    errors.mockRestore();
  }
});

test('a filter that returns an HTTP Response to a message is refused clearly', async () => {
  const errors = spyOn(console, 'error').mockImplementation(() => {});

  try {
    class HttpOnly {
      catch() {
        return new Response('nope', { status: 418 });
      }
    }
    @WebSocketGateway('/f', { origin: '*' })
    @UseFilters(HttpOnly)
    class G {
      @SubscribeMessage('fail')
      fail() {
        throw new Error('boom');
      }
    }
    const url = await serve(G);
    const ws = await connectWs(new URL('/f', url));
    const refused = await ws.request('fail').catch((e: unknown) => e);

    expect((refused as WsTestError).payload.message).toBe('Internal server error');
    const logged = errors.mock.calls.flat().map(String).join('\n');

    expect(logged).toContain('HttpOnly.catch() returned a Response to a WebSocket message');
    await ws.close();
  } finally {
    errors.mockRestore();
  }
});

test('handleDisconnect runs outside the message call that closed the connection', async () => {
  const seen: unknown[] = [];

  @WebSocketGateway('/bye', { origin: '*' })
  class G {
    handleDisconnect(_client: WsClient) {
      seen.push(currentCall());
    }
    @SubscribeMessage('bye')
    bye(ctx: WsCtx) {
      ctx.client.close(1000, 'bye');
    }
  }
  const url = await serve(G);
  const ws = await connectWs(new URL('/bye', url));

  ws.send('bye');
  await until(() => seen.length === 1);
  expect(seen).toEqual([undefined]);
});

const log: string[] = [];

@Injectable({ scope: Scope.REQUEST })
class PerConnection implements OnRequestDestroy {
  onRequestDestroy() {
    log.push('scope ended');
  }
}

test('a scoped message that closes its connection before its first await keeps the scope', async () => {
  log.length = 0;
  @WebSocketGateway('/self', { origin: '*' })
  class G {
    private readonly per = inject(PerConnection);
    @SubscribeMessage('leave')
    async leave(ctx: WsCtx) {
      void this.per;
      ctx.client.close(1000, 'leaving');
      await Bun.sleep(40);
      log.push('handler done');
    }
  }
  const url = await serve(G, [PerConnection]);
  const ws = await connectWs(new URL('/self', url));

  ws.send('leave');
  await until(() => log.includes('scope ended'));
  expect(log).toEqual(['handler done', 'scope ended']);
});

test('client.drained() resolves at once when nothing is queued', async () => {
  @WebSocketGateway('/d', { origin: '*' })
  class G {
    @SubscribeMessage('wait')
    async wait(ctx: WsCtx) {
      await ctx.client.drained();

      return 'drained';
    }
  }
  const url = await serve(G);
  const ws = await connectWs(new URL('/d', url));

  expect(await ws.request('wait')).toBe('drained');
  await ws.close();
});

test("heartbeat and idle timers don't start when Bun.serve can't", async () => {
  @WebSocketGateway('/hb', {
    origin: '*',
    heartbeat: { interval: 50, timeout: 50 },
    idleTimeout: 100,
  })
  class G {
    @SubscribeMessage('x')
    x() {}
  }
  const taken = Bun.serve({ port: 0, hostname: LOOPBACK, fetch: () => new Response() });
  const intervals = spyOn(globalThis, 'setInterval');

  try {
    const { app } = await boot(G);

    await expect(listenLocal(app, { port: taken.port })).rejects.toThrow();
    expect(intervals).not.toHaveBeenCalled();
  } finally {
    intervals.mockRestore();
    await taken.stop(true);
  }
});
