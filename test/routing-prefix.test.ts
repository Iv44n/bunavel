// app.setGlobalPrefix(): controllers, @Sse routes and gateways get it (excludes aside);
// static files, mounts, HTML pages and health endpoints keep their paths.
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  Post,
  Sse,
  Version,
  type Application,
  type Ctx,
} from 'bunavel';
import { HealthModule } from 'bunavel/health';
import { SubscribeMessage, WebSocketGateway, type WsCtx } from 'bunavel/ws';
import index from './fixtures/fullstack/index.html';
import { listenLocal } from './fixtures/listen';

const tmp = mkdtempSync(join(tmpdir(), 'bunavel-prefix-'));

writeFileSync(join(tmp, 'logo.txt'), 'logo');
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

@Controller('users')
class Users {
  @Get(':id')
  find(ctx: Ctx<':id'>) {
    return { id: ctx.params.id, route: ctx.route.path };
  }

  @Sse('feed')
  async *feed() {
    yield { data: 'tick' };
  }
}

@Controller('health')
class Health {
  @Get()
  ok() {
    return 'up';
  }
}

@Controller('webhooks')
class Webhooks {
  @Post('stripe')
  stripe() {
    return 'received';
  }

  @Get('stripe')
  info() {
    return 'info';
  }
}

@WebSocketGateway('/live')
class Live {
  @SubscribeMessage('ping')
  ping(ctx: WsCtx) {
    return { pong: ctx.client.id !== undefined };
  }
}

@WebSocketGateway('/raw')
class Raw {
  @SubscribeMessage('ping')
  ping() {
    return 'pong';
  }
}

async function make(
  setup: (app: Application) => void,
  controllers: Function[] = [Users, Health, Webhooks],
  providers: Function[] = [],
  imports: unknown[] = [],
) {
  @Module({
    controllers: controllers as never,
    providers: providers as never,
    imports: imports as never,
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  setup(app);
  apps.push(app);

  return app;
}

const prefixed = (app: Application) =>
  app.setGlobalPrefix('api', { exclude: ['health', { path: 'webhooks/*', method: 'POST' }] });

describe('the global prefix', () => {
  test('applies to controller routes, except the excluded ones', async () => {
    const app = await make(prefixed);

    expect(await (await app.handle('/api/users/3')).json()).toEqual({
      id: '3',
      route: '/api/users/:id',
    });
    expect((await app.handle('/users/3')).status).toBe(404);
    expect(await (await app.handle('/health')).text()).toBe('up');
    expect((await app.handle('/api/health')).status).toBe(404);
    // Method-limited exclude: POST stays outside, GET gets the prefix.
    expect(await (await app.handle('/webhooks/stripe', { method: 'POST' })).text()).toBe(
      'received',
    );
    expect(await (await app.handle('/api/webhooks/stripe')).text()).toBe('info');
    // The path has a POST route: a GET there is a 405.
    expect((await app.handle('/webhooks/stripe')).status).toBe(405);
  });

  test('@Sse routes get it', async () => {
    const app = await make(prefixed);
    const res = await app.handle('/api/users/feed');

    expect(await res.text()).toContain('data: tick');
  });

  test('comes before the URI version segment', async () => {
    @Controller('things')
    class Things {
      @Get()
      @Version('2')
      list() {
        return 'v2';
      }
    }
    const app = await make(
      (a) => {
        prefixed(a);
        a.enableVersioning({ type: 'uri' });
      },
      [Things, Health],
    );

    expect(await (await app.handle('/api/v2/things')).text()).toBe('v2');
    expect((await app.handle('/v2/api/things')).status).toBe(404);
    expect(await (await app.handle('/health')).text()).toBe('up');
  });

  test("'/', '' and '/api/' normalize; bad prefixes are refused", async () => {
    const root = await make((a) => a.setGlobalPrefix('/'));

    expect((await root.handle('/users/1')).status).toBe(200);
    const slashed = await make((a) => {
      expect(() => a.setGlobalPrefix(':tenant')).toThrow(/use a literal path/);
      expect(() => a.setGlobalPrefix('a//b')).toThrow(/use a literal path/);
      expect(() => a.setGlobalPrefix('api', { exclude: ['a/*/b'] })).toThrow(
        /a wildcard must be the whole final segment/,
      );
      a.setGlobalPrefix('/api/v1/');
    });

    expect((await slashed.handle('/api/v1/users/1')).status).toBe(200);
    expect(() => slashed.setGlobalPrefix('x')).toThrow(
      /setGlobalPrefix\(\) must be called before listen\(\), init\(\) or handle\(\)/,
    );
  });

  test("gateways' upgrade paths get it, unless excluded", async () => {
    const app = await make(
      (a) => a.setGlobalPrefix('api', { exclude: ['raw'] }),
      [Users],
      [Live, Raw],
    );
    const server = await listenLocal(app, { reusePort: false });
    const talk = (path: string) =>
      new Promise<string>((resolve, reject) => {
        const url = new URL(path, server.url);

        url.protocol = 'ws:';
        const ws = new WebSocket(url);

        ws.onopen = () => ws.send(JSON.stringify({ event: 'ping' }));

        ws.onmessage = (e) => {
          resolve(String(e.data));
          ws.close();
        };

        ws.onerror = () => reject(new Error(`no socket at ${path}`));
      });

    expect(await talk('/api/live')).toContain('pong');
    expect(await talk('/raw')).toContain('pong');
    expect(app.routeList()).toContainEqual({
      method: 'GET',
      path: '/api/live',
      controller: 'Live',
      handler: 'websocket',
    });
    const plain = await fetch(new URL('/live', server.url));

    expect(plain.status).toBe(404);
  });

  test('static files, mounts and health endpoints keep their own paths', async () => {
    const app = await make(
      (a) => {
        prefixed(a);
        a.useStaticAssets(tmp, { prefix: '/assets' });
        a.mount('/hooks', () => new Response('mounted'));
      },
      [Users],
      [],
      [HealthModule.forRoot()],
    );

    expect(await (await app.handle('/assets/logo.txt')).text()).toBe('logo');
    expect(await (await app.handle('/hooks/x')).text()).toBe('mounted');
    expect((await app.handle('/health/live')).status).toBe(200);
    expect((await app.handle('/api/health/live')).status).toBe(404);
    const server = await listenLocal(app);

    expect(await (await fetch(new URL('/assets/logo.txt', server.url))).text()).toBe('logo');
    expect((await fetch(new URL('/api/users/1', server.url))).status).toBe(200);
  });

  test('a single-page app keeps the JSON 404 under the prefix', async () => {
    const app = await make(
      (a) => {
        a.setGlobalPrefix('rest');
        a.useHtml('/*', index);
      },
      [Users],
    );
    const list = app.routeList();

    for (const path of ['/rest', '/rest/*'])
      expect(list).toContainEqual({ method: 'GET', path, controller: 'html', handler: 'notFound' });

    const server = await listenLocal(app);
    const miss = await fetch(new URL('/rest/nothing', server.url));

    expect(miss.status).toBe(404);
    expect(await miss.json()).toMatchObject({ statusCode: 404 });
    expect((await fetch(new URL('/rest/users/1', server.url))).status).toBe(200);
    const page = await fetch(new URL('/client/route', server.url));

    expect(await page.text()).toContain('fullstack fixture');
  });
});
