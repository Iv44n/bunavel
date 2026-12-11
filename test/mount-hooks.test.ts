// The http package's hooks for packages that serve their own protocol: a mount's Context
// argument, Mountable.upgrade(), upgradeRaw() sockets and the GlobalEnhancers global.
import { afterEach, describe, expect, mock, test } from 'bun:test';
import type { Server } from 'bun';
import {
  Bunavel,
  ConflictException,
  Controller,
  ErrorMappers,
  Get,
  Module,
  Mount,
  inject,
  requestId,
  type Application,
  type Context,
  type Mountable,
} from 'bunavel';
import { SubscribeMessage, WebSocketGateway } from 'bunavel/ws';
import { GlobalEnhancers, upgradeRaw, type RawSocketHandler } from '@bunavel/http/internal';
import { listenLocal } from './fixtures/listen';

const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

const until = async (check: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;

  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');

    await Bun.sleep(5);
  }
};

const seen: Array<Context | undefined> = [];
const events: string[] = [];
let handlerFactory: () => RawSocketHandler;
const slowUpgrade = { started: false, release: () => {}, gate: Promise.resolve() };

@Mount()
class EchoMount implements Mountable {
  readonly path = '/echo';
  readonly exact = true;
  fetch(_req: Request, _server: Server<unknown>, ctx?: Context) {
    seen.push(ctx);

    return new Response(ctx?.requestId ?? 'no ctx');
  }
  upgrade(req: Request, server: Server<unknown>) {
    const protocol = req.headers.get('sec-websocket-protocol') ?? '';

    if (protocol === 'refuse') return new Response('refused', { status: 400 });

    if (protocol === 'throw') throw new Error('upgrade failed');

    if (protocol === 'slow') {
      // Upgrades once the test releases the gate (to land after shutdown has begun).
      slowUpgrade.started = true;

      return slowUpgrade.gate.then(() => {
        upgradeRaw(server, req, handlerFactory(), { 'sec-websocket-protocol': 'slow' });

        return undefined;
      });
    }

    const ok = upgradeRaw(
      server,
      req,
      handlerFactory(),
      protocol ? { 'sec-websocket-protocol': protocol } : undefined,
    );

    return ok ? undefined : new Response('no upgrade', { status: 426 });
  }
}

@Mount()
class PlainMount implements Mountable {
  readonly path = '/plain';
  fetch(_req: Request, _server: Server<unknown>, ctx?: Context) {
    seen.push(ctx);

    return new Response(ctx ? 'ctx' : 'none');
  }
}

@WebSocketGateway('/gw', { origin: '*' })
class Gateway {
  @SubscribeMessage('ping')
  ping() {
    return 'pong';
  }
}

const echoHandler = (): RawSocketHandler => ({
  open: (ws) => {
    events.push('open');
    ws.sendText('hello');
  },
  message: (ws, data) => {
    events.push(`message:${String(data)}`);

    if (String(data) === 'boom') throw new Error('handler failed');

    ws.sendText(`echo:${String(data)}`);
  },
  close: (_ws, code) => events.push(`close:${code}`),
});

async function create(withMiddleware: boolean) {
  @Module({ providers: [EchoMount, PlainMount, Gateway] })
  class M {}
  const app = await Bunavel.create(M);

  if (withMiddleware) app.use(requestId());

  apps.push(app);

  return app;
}

describe('a mount receives the Context middleware saw', () => {
  test('with middleware: the third argument is that Context', async () => {
    seen.length = 0;
    const app = await create(true);
    const res = await app.handle('/echo', { headers: { 'x-request-id': 'abc' } });

    expect(await res.text()).toBe('abc');
    expect(res.headers.get('x-request-id')).toBe('abc');
    expect(seen[0]?.route.path).toBe('/echo');
  });

  test('without middleware: undefined', async () => {
    seen.length = 0;
    const app = await create(false);

    expect(await (await app.handle('/plain/x')).text()).toBe('none');
    expect(seen).toEqual([undefined]);
  });
});

describe('Mountable.upgrade()', () => {
  test('takes WebSocket upgrades before middleware; other GETs reach fetch', async () => {
    events.length = 0;
    handlerFactory = echoHandler;
    const app = await create(true);
    const server = await listenLocal(app);
    const ws = new WebSocket(`ws://${server.hostname}:${server.port}/echo`, 'proto-x');
    const messages: string[] = [];

    ws.addEventListener('message', (e) => messages.push(String(e.data)));
    await new Promise((resolve) => ws.addEventListener('open', resolve));
    expect(ws.protocol).toBe('proto-x');
    ws.send('one');
    await until(() => messages.length === 2);
    expect(messages).toEqual(['hello', 'echo:one']);
    ws.close(4000);
    await until(() => events.includes('close:4000'));
    expect(events).toEqual(['open', 'message:one', 'close:4000']);
    // A plain GET still goes to fetch, through middleware.
    const res = await fetch(`http://${server.hostname}:${server.port}/echo`, {
      headers: { 'x-request-id': 'r1' },
    });

    expect(await res.text()).toBe('r1');
  });

  test('a Response refuses the upgrade; a throw answers 500', async () => {
    handlerFactory = echoHandler;
    const app = await create(false);
    const server = await listenLocal(app);
    const headers = (protocol: string) => ({
      upgrade: 'websocket',
      connection: 'upgrade',
      'sec-websocket-version': '13',
      'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      'sec-websocket-protocol': protocol,
    });
    const base = `http://${server.hostname}:${server.port}/echo`;

    expect((await fetch(base, { headers: headers('refuse') })).status).toBe(400);
    const original = console.error;

    console.error = () => {};

    try {
      expect((await fetch(base, { headers: headers('throw') })).status).toBe(500);
    } finally {
      console.error = original;
    }
  });

  test('app.handle() has no socket: upgradeRaw() returns false', async () => {
    handlerFactory = echoHandler;
    const app = await create(false);
    const res = await app.handle('/echo', { headers: { upgrade: 'websocket' } });

    expect(res.status).toBe(426);
  });
});

describe('upgradeRaw() sockets', () => {
  test('a socket that opens after shutdown began is closed, and its close handler runs', async () => {
    events.length = 0;
    handlerFactory = echoHandler;
    slowUpgrade.started = false;
    slowUpgrade.gate = new Promise<void>((r) => (slowUpgrade.release = r));
    const app = await create(false);

    apps.splice(apps.indexOf(app), 1);
    const server = await listenLocal(app);
    const ws = new WebSocket(`ws://${server.hostname}:${server.port}/echo`, 'slow');
    const closed = new Promise<CloseEvent>((r) => ws.addEventListener('close', r));

    await until(() => slowUpgrade.started);
    const closing = app.close();

    // close() marks the WebSocket handler as closing before it stops the server.
    await Bun.sleep(5);
    slowUpgrade.release();
    expect((await closed).code).toBe(1001);
    await closing;
    // Never opened for the handler, yet its close ran (where it would end a request scope).
    expect(events).toEqual(['close:1001']);
  });

  test('a throwing handler is reported and the socket stays open; gateways still work', async () => {
    events.length = 0;
    handlerFactory = echoHandler;
    const errors = mock(() => {});
    const original = console.error;

    console.error = errors;

    try {
      const app = await create(false);
      const server = await listenLocal(app);
      const ws = new WebSocket(`ws://${server.hostname}:${server.port}/echo`);
      const messages: string[] = [];

      ws.addEventListener('message', (e) => messages.push(String(e.data)));
      await new Promise((resolve) => ws.addEventListener('open', resolve));
      ws.send('boom');
      ws.send('after');
      await until(() => messages.includes('echo:after'));
      expect(errors).toHaveBeenCalledTimes(1);
      const gw = new WebSocket(`ws://${server.hostname}:${server.port}/gw`);
      const replies: string[] = [];

      gw.addEventListener('message', (e) => replies.push(String(e.data)));
      await new Promise((resolve) => gw.addEventListener('open', resolve));
      gw.send(JSON.stringify({ event: 'ping' }));
      await until(() => replies.length === 1);
      expect(JSON.parse(replies[0]!)).toEqual({ event: 'ping', data: 'pong' });
      ws.close();
      gw.close();
    } finally {
      console.error = original;
    }
  });

  test('app.close() closes raw sockets with 1001', async () => {
    handlerFactory = echoHandler;
    const app = await create(false);
    const server = await listenLocal(app);
    const ws = new WebSocket(`ws://${server.hostname}:${server.port}/echo`);

    await new Promise((resolve) => ws.addEventListener('open', resolve));
    const closed = new Promise<CloseEvent>((resolve) => ws.addEventListener('close', resolve));

    apps.splice(apps.indexOf(app), 1);
    await app.close();
    expect((await closed).code).toBe(1001);
  });
});

describe('GlobalEnhancers', () => {
  test("live views of the app's global enhancers, mappers and unhandled-error hook", async () => {
    class Domain extends Error {}
    class Contributes {
      constructor() {
        inject(ErrorMappers).add((e) =>
          e instanceof Domain ? new ConflictException('module') : undefined,
        );
      }
    }
    @Controller('/x')
    class C {
      @Get() get() {
        return 'x';
      }
    }
    @Module({ providers: [Contributes], controllers: [C] })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    const globals = app.get(GlobalEnhancers);
    const guard = { canActivate: () => true };
    const interceptor = { intercept: (_c: Context, next: () => Promise<unknown>) => next() };
    const filter = { catch: () => 'x' };

    app.useGlobalGuards(guard).useGlobalInterceptors(interceptor).useGlobalFilters(filter);
    const own = () => undefined;

    app.mapErrors(own);
    expect(globals.guards).toEqual([guard]);
    expect(globals.interceptors).toEqual([interceptor]);
    expect(globals.filters).toEqual([filter]);
    const mappers = globals.mappers();

    // The app's, then modules', then the default sqlErrors().
    expect(mappers).toHaveLength(3);
    expect(mappers[0]).toBe(own);
    expect((mappers[1]!(new Domain(), undefined as never) as Error).message).toBe('module');
    const reported = mock(() => {});

    app.onUnhandledError = reported;
    const error = new Error('x');

    globals.onUnhandled(error, undefined as never);
    expect(reported).toHaveBeenCalledWith(error, undefined);
  });

  test('before an app attaches it, it is empty', () => {
    const globals = new GlobalEnhancers();

    expect(globals.guards).toEqual([]);
    expect(globals.interceptors).toEqual([]);
    expect(globals.filters).toEqual([]);
    expect(globals.mappers()).toEqual([]);
  });
});
