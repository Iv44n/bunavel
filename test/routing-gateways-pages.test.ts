// The global prefix and versions with WsServer.of(), single-page apps under URI versioning,
// and the no-match warning for patterns written in several forms.
import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  Version,
  type Application,
  type ConfiguresMiddleware,
  type Context,
  type MiddlewareConsumer,
  type Next,
} from 'bunavel';
import { SubscribeMessage, WebSocketGateway, WsServer } from 'bunavel/ws';
import index from './fixtures/fullstack/index.html';
import { listenLocal } from './fixtures/listen';

const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

@WebSocketGateway('/live')
class Live {
  @SubscribeMessage('ping')
  ping() {
    return 'pong';
  }
}

@Controller('users')
class Users {
  @Get(':id')
  @Version('1')
  find() {
    return { ok: true };
  }
}

async function make(
  setup: (app: Application) => void,
  controllers: Function[] = [],
  providers: Function[] = [],
  configure?: (consumer: MiddlewareConsumer) => void,
) {
  @Module({ controllers: controllers as never, providers: providers as never })
  class AppModule implements ConfiguresMiddleware {
    configure(consumer: MiddlewareConsumer) {
      configure?.(consumer);
    }
  }
  const app = await Bunavel.create(AppModule);

  setup(app);
  apps.push(app);

  return app;
}

describe('WsServer.of() with a global prefix', () => {
  test('the path as written and the served path name one namespace, before listen() too', async () => {
    const app = await make((a) => a.setGlobalPrefix('api'), [], [Live]);
    const ws = app.get(WsServer);
    const early = ws.of('/live'); // before routes compiled: resolved on first use

    await app.init();
    expect(ws.of('/live').path).toBe('/api/live');
    expect(ws.of('/api/live')).toBe(ws.of('live'));
    expect(early.path).toBe('/api/live');
    expect(() => ws.of('/nope')).toThrow(/WsServer.of\('\/nope'\): no gateway serves \/nope/);
    const server = await listenLocal(app, { reusePort: false });
    const url = new URL('/api/live', server.url);

    url.protocol = 'ws:';
    const socket = new WebSocket(url);

    await new Promise((resolve) => (socket.onopen = resolve));
    const got = new Promise<string>(
      (resolve) => (socket.onmessage = (e) => resolve(String(e.data))),
    );

    early.emit('notice', { hi: 1 });
    expect(JSON.parse(await got)).toMatchObject({ event: 'notice', data: { hi: 1 } });
    socket.close();
  });

  test('a lazy namespace for a path no gateway serves throws once routes compiled', async () => {
    const app = await make((a) => a.setGlobalPrefix('api'), [], [Live]);
    const stray = app.get(WsServer).of('/elsewhere');

    await app.init();
    expect(() => stray.emit('x')).toThrow(/no gateway serves \/elsewhere/);
  });
});

describe('single-page apps under URI versioning', () => {
  test('served versions keep the JSON 404; the global prefix covers unknown ones', async () => {
    const plain = await make(
      (a) => {
        a.enableVersioning({ type: 'uri' });
        a.useHtml('/*', index);
      },
      [Users],
    );
    const server = await listenLocal(plain);
    const at = (p: string) => fetch(new URL(p, server.url));

    expect((await at('/v1/users/1')).status).toBe(200);
    const miss = await at('/v1/nothing');

    expect(miss.status).toBe(404);
    expect(await miss.json()).toMatchObject({ statusCode: 404 });
    // An unknown version without a global prefix is a client route (see the README).
    expect(await (await at('/v9/users/1')).text()).toContain('fullstack fixture');

    const prefixed = await make(
      (a) => {
        a.setGlobalPrefix('api');
        a.enableVersioning({ type: 'uri' });
        a.useHtml('/*', index);
      },
      [Users],
    );
    const s2 = await listenLocal(prefixed);
    const unknown = await fetch(new URL('/api/v9/users/1', s2.url));

    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ statusCode: 404 });
  });
});

describe('the no-match warning', () => {
  test('a pattern written with and without the prefix warns for neither', async () => {
    const mark = (ctx: Context, next: Next) => next();
    const warn = console.warn;
    const warnings: string[] = [];

    console.warn = (m: string) => void warnings.push(m);

    try {
      const app = await make(
        (a) => {
          a.setGlobalPrefix('api');
          a.enableVersioning({ type: 'uri' });
        },
        [Users],
        [],
        (c) =>
          c
            .apply(mark)
            .exclude('/api/v1/users/:id')
            .forRoutes('users/:id', '/api/v1/users/:id', 'ghosts'),
      );

      await app.init();
    } finally {
      console.warn = warn;
    }

    expect(warnings.filter((w) => w.includes('matches no routes'))).toEqual([
      "[bunavel] AppModule: middleware forRoutes('ghosts') matches no routes",
    ]);
  });
});
