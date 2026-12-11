/**
 * Gateway messages follow the call model of routes: an interceptor's next({ signal }) is an
 * attempt of its own (a retry runs in a live call), a @Timeout on the handler aborts only its
 * invocation, and work an abort left running keeps the connection's scope open past its close.
 */
import { afterEach, expect, test } from 'bun:test';
import {
  Bunavel,
  inject,
  Injectable,
  Module,
  Scope,
  UseInterceptors,
  type Application,
  type Class,
  type Interceptor,
  type InterceptorNext,
  type OnRequestDestroy,
} from 'bunavel';
import { ResilienceModule, Timeout } from 'bunavel/resilience';
import { connectWs } from 'bunavel/testing';
import { SubscribeMessage, WebSocketGateway, type WsContext, type WsCtx } from 'bunavel/ws';
import { listenLocal } from './fixtures/listen';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function until(fn: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;

  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');

    await Bun.sleep(5);
  }
}

async function boot(gateway: Class, providers: Class[] = []) {
  @Module({
    imports: [ResilienceModule.forRoot({ logger: false })],
    providers: [gateway, ...providers],
  })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);
  const url = (await listenLocal(app)).url;

  return { app, url: (path: string) => new URL(path, url) };
}

const log: string[] = [];

@Injectable({ scope: Scope.REQUEST })
class PerConnection implements OnRequestDestroy {
  onRequestDestroy() {
    log.push('scope ended');
  }
}

class Deadline implements Interceptor<WsContext> {
  intercept(_ctx: WsContext, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(15) });
  }
}

class RetryOnce implements Interceptor<WsContext> {
  async intercept(_ctx: WsContext, next: InterceptorNext) {
    try {
      return await next({ signal: AbortSignal.timeout(15) });
    } catch {
      return next();
    }
  }
}

test("a retry after an interceptor's aborted next() runs in a live call", async () => {
  let calls = 0;

  @WebSocketGateway('/retry', { origin: '*' })
  class G {
    @SubscribeMessage('flaky')
    @UseInterceptors(RetryOnce)
    async flaky(ctx: WsCtx) {
      if (++calls === 1) {
        // The attempt's signal: read here, in the attempt, not in the listener.
        const signal = ctx.signal;

        await new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        );
      }

      ctx.throwIfAborted();

      return { calls, aborted: ctx.aborted };
    }
  }
  const { url } = await boot(G);
  const ws = await connectWs(url('/retry'));

  expect(await ws.request('flaky')).toEqual({ calls: 2, aborted: false });
  await ws.close();
});

test("a @Timeout on the handler aborts its invocation's signal, not the connection's calls", async () => {
  const seen: { inside?: boolean } = {};

  @WebSocketGateway('/timeout', { origin: '*' })
  class G {
    @SubscribeMessage('slow')
    @Timeout(15)
    async slow(ctx: WsCtx) {
      const signal = ctx.signal;

      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
      seen.inside = signal.aborted;

      return 'late';
    }

    @SubscribeMessage('echo')
    echo(ctx: WsCtx) {
      return ctx.data;
    }
  }
  const { url } = await boot(G);
  const ws = await connectWs(url('/timeout'));

  ws.send('slow', undefined, 1);
  const reply = (await ws.next()) as { event: string; id: number };

  expect(reply.event).toBe('exception');
  expect(reply.id).toBe(1);
  await until(() => seen.inside !== undefined);
  expect(seen.inside).toBe(true);
  expect(await ws.request('echo', 'still open')).toBe('still open');
  await ws.close();
});

@WebSocketGateway('/held', { origin: '*' })
class HeldGateway {
  private readonly per = inject(PerConnection);

  @SubscribeMessage('hung')
  @UseInterceptors(Deadline)
  async hung() {
    void this.per;
    await Bun.sleep(80); // ignores the signal
    log.push('hung done');

    return 'late';
  }

  @SubscribeMessage('running')
  async running() {
    void this.per;
    await Bun.sleep(60);
    log.push('running done');

    return 'late';
  }
}

test('work an abort left running keeps the connection scope open past its close', async () => {
  log.length = 0;
  const { url } = await boot(HeldGateway, [PerConnection]);
  const ws = await connectWs(url('/held'));

  ws.send('hung', undefined, 1);
  expect(await ws.next()).toEqual({
    event: 'exception',
    data: { status: 'error', message: 'The call was aborted' },
    id: 1,
  });
  await ws.close();
  await until(() => log.includes('scope ended'));
  expect(log).toEqual(['hung done', 'scope ended']);
});

test('a scoped message still running when the connection closes holds its scope', async () => {
  log.length = 0;
  const { url } = await boot(HeldGateway, [PerConnection]);
  const ws = await connectWs(url('/held'));

  ws.send('running', undefined, 1);
  await Bun.sleep(10);
  await ws.close();
  await until(() => log.includes('scope ended'));
  expect(log).toEqual(['running done', 'scope ended']);
});

test('app.close() waits for a connection scope held by its messages', async () => {
  log.length = 0;
  const { app, url } = await boot(HeldGateway, [PerConnection]);
  const ws = await connectWs(url('/held'));

  ws.send('hung', undefined, 1);
  await ws.next();
  await app.close();
  apps.length = 0;
  expect(log).toEqual(['hung done', 'scope ended']);
});
