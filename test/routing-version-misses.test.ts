// Under header versioning, a version a path doesn't serve goes on to the next route Bun
// would pick (broader versioned paths, neutral routes, mounts), and to the 404 last.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, Version, type Application, type Ctx } from 'bunavel';
import { listenLocal } from './fixtures/listen';

const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

async function make(controllers: Function[], setup: (app: Application) => void) {
  @Module({ controllers: controllers as never })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  setup(app);
  apps.push(app);

  return app;
}

describe('a version miss goes on to the next route Bun would pick', () => {
  @Controller('users')
  class Chain {
    @Get('me')
    @Version('2')
    me() {
      return 'me v2';
    }
    @Get(':id')
    @Version('1')
    find(ctx: Ctx<':id'>) {
      return `id v1 ${ctx.params.id}`;
    }
    @Get('*')
    @Version('3')
    rest() {
      return 'rest v3';
    }
  }

  test('through a chain of versioned paths, then the 404', async () => {
    const app = await make([Chain], (a) => a.enableVersioning({ type: 'header', header: 'x-v' }));

    const as = async (v: string, path = '/users/me') => {
      const res = await app.handle(path, { headers: { 'x-v': v } });

      return res.status === 200 ? res.text() : res.status;
    };

    expect(await as('2')).toBe('me v2');
    expect(await as('1')).toBe('id v1 me');
    expect(await as('3')).toBe('rest v3');
    expect(await as('3', '/users/7')).toBe('rest v3');
    expect(await as('9')).toBe(404);
    const server = await listenLocal(app);
    const res = await fetch(new URL('/users/me', server.url), { headers: { 'x-v': '3' } });

    expect(await res.text()).toBe('rest v3');
  });

  test('a neutral route or a mount on the way answers what no version claims', async () => {
    @Controller('things')
    class Things {
      @Get('me')
      @Version('2')
      me() {
        return 'me v2';
      }
      @Get(':id')
      find() {
        return 'neutral';
      }
    }
    @Controller('docs')
    class Docs {
      @Get('me')
      @Version('2')
      me() {
        return 'docs v2';
      }
    }
    const app = await make([Things, Docs], (a) => {
      a.enableVersioning({ type: 'header', header: 'x-v' });
      a.mount('/docs', () => new Response('mounted'));
    });
    const as = async (path: string, v: string) =>
      (await app.handle(path, { headers: { 'x-v': v } })).text();

    expect(await as('/things/me', '2')).toBe('me v2');
    expect(await as('/things/me', '5')).toBe('neutral');
    expect(await as('/docs/me', '2')).toBe('docs v2');
    expect(await as('/docs/me', '5')).toBe('mounted');
  });
});
