/**
 * Where a gateway's class-level guards run (`classGuards`, the upgrade by default), the same
 * rule for the app's global guards under `inheritAppConfig`, and ThrottlerGuard on messages.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Module,
  UseGuards,
  type Application,
  type CanActivate,
  type Class,
} from 'bunavel';
import { ThrottlerGuard, ThrottlerModule, seconds } from 'bunavel/throttler';
import { connectWs, WsTestError } from 'bunavel/testing';
import { SubscribeMessage, WebSocketGateway, WsContext, type WsCtx } from 'bunavel/ws';
import { listenLocal } from './fixtures/listen';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

let seen: string[] = [];

/** Records where it ran: 'http' on the upgrade, 'ws' on a message. */
class Where implements CanActivate {
  canActivate(ctx: unknown) {
    seen.push(ctx instanceof WsContext ? 'ws' : 'http');

    return true;
  }
}

async function boot(gateway: Class, setup?: (app: Application) => void, imports: Class[] = []) {
  @Module({ imports, providers: [gateway] })
  class M {}
  const app = await Bunavel.create(M);

  setup?.(app);
  apps.push(app);

  return (await listenLocal(app)).url;
}

function gatewayWith(classGuards?: 'upgrade' | 'messages' | 'both', inheritAppConfig = false) {
  @WebSocketGateway('/g', { origin: '*', classGuards, inheritAppConfig })
  @UseGuards(Where)
  class G {
    @SubscribeMessage('echo')
    echo(ctx: WsCtx) {
      return ctx.data;
    }
  }

  return G;
}

async function twoMessages(url: URL): Promise<string[]> {
  seen = [];
  const ws = await connectWs(new URL('/g', url));

  expect(await ws.request('echo', 1)).toBe(1);
  expect(await ws.request('echo', 2)).toBe(2);
  await ws.close();

  return seen;
}

describe('classGuards', () => {
  test("class-level guards run on the upgrade only by default ('upgrade')", async () => {
    expect(await twoMessages(await boot(gatewayWith()))).toEqual(['http']);
  });

  test("'messages' runs them on every message only", async () => {
    expect(await twoMessages(await boot(gatewayWith('messages')))).toEqual(['ws', 'ws']);
  });

  test("'both' runs them on the upgrade and every message", async () => {
    expect(await twoMessages(await boot(gatewayWith('both')))).toEqual(['http', 'ws', 'ws']);
  });

  test('inherited global guards follow the same rule, and always guard the upgrade', async () => {
    // A gateway with no class guard of its own: only the global one records.
    const bare = (classGuards?: 'messages') => {
      @WebSocketGateway('/g', { origin: '*', classGuards, inheritAppConfig: true })
      class G {
        @SubscribeMessage('echo')
        echo(ctx: WsCtx) {
          return ctx.data;
        }
      }

      return G;
    };

    const global = (app: Application) => app.useGlobalGuards(Where);

    expect(await twoMessages(await boot(bare(), global))).toEqual(['http']);
    expect(await twoMessages(await boot(bare('messages'), global))).toEqual(['http', 'ws', 'ws']);
  });

  test('a bad classGuards value fails where it is written', () => {
    expect(() => WebSocketGateway('/x', { classGuards: 'never' as unknown as 'upgrade' })).toThrow(
      /classGuards must be 'upgrade', 'messages' or 'both'/,
    );
  });
});

describe('ThrottlerGuard on gateways', () => {
  const throttler = ThrottlerModule.forRoot([{ name: 'default', ttl: seconds(10), limit: 2 }]);

  test('a global ThrottlerGuard with inheritAppConfig limits the upgrade, not messages', async () => {
    const url = await boot(
      gatewayWith(undefined, true),
      (app) => app.useGlobalGuards(ThrottlerGuard),
      [throttler as unknown as Class],
    );
    const ws = await connectWs(new URL('/g', url));

    for (let i = 0; i < 5; i++) expect(await ws.request('echo', i)).toBe(i);

    await ws.close();
  });

  test('on messages it counts per event against the connection, and refuses with an exception', async () => {
    @WebSocketGateway('/g', { origin: '*' })
    class G {
      @SubscribeMessage('limited')
      @UseGuards(ThrottlerGuard)
      limited() {
        return 'ok';
      }

      @SubscribeMessage('other')
      @UseGuards(ThrottlerGuard)
      other() {
        return 'other';
      }
    }
    const url = await boot(G, undefined, [throttler as unknown as Class]);
    const ws = await connectWs(new URL('/g', url));

    expect(await ws.request('limited')).toBe('ok');
    expect(await ws.request('limited')).toBe('ok');
    const refused = await ws.request('limited').catch((e: unknown) => e);

    expect(refused).toBeInstanceOf(WsTestError);
    expect((refused as WsTestError).payload).toMatchObject({ message: 'Too Many Requests' });
    // Another event has its own count.
    expect(await ws.request('other')).toBe('other');
    await ws.close();
  });

  test("an event's count belongs to its gateway: the same event on two gateways counts apart", async () => {
    const one = ThrottlerModule.forRoot([{ name: 'default', ttl: seconds(10), limit: 1 }]);

    const make = (path: string) => {
      @WebSocketGateway(path, { origin: '*' })
      class G {
        @SubscribeMessage('x')
        @UseGuards(ThrottlerGuard)
        x() {
          return path;
        }
      }

      return G;
    };

    const A = make('/a');
    const B = make('/b');

    @Module({ imports: [one as unknown as Class], providers: [A, B] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    const url = (await listenLocal(app)).url;
    const a = await connectWs(new URL('/a', url));
    const b = await connectWs(new URL('/b', url));

    expect(await a.request('x')).toBe('/a');
    expect(await b.request('x')).toBe('/b');
    await a.close();
    await b.close();
  });
});
