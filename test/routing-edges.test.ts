// Routing edge cases: option validation, literal versioned paths over param routes, module
// middleware under RouterModule paths, failing custom extractors, @Cors() across versions.
import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Catch,
  Controller,
  Cors,
  Get,
  Module,
  RouterModule,
  Version,
  type Application,
  type ConfiguresMiddleware,
  type Context,
  type Ctx,
  type ExceptionFilter,
  type MiddlewareConsumer,
  type Next,
  type VersioningOptions,
} from 'bunavel';
import { Logger, LoggerModule } from 'bunavel/logger';
import { captureLogs, testLoggerOptions } from 'bunavel/logger/testing';
import { OpenApiModule } from 'bunavel/openapi';
import { listenLocal } from './fixtures/listen';

const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

async function make(
  controllers: Function[],
  setup: (app: Application) => void = () => {},
  imports: unknown[] = [],
) {
  @Module({ controllers: controllers as never, imports: imports as never })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  setup(app);
  apps.push(app);

  return app;
}

@Controller('users')
class Users {
  @Get('me')
  @Version('2')
  me() {
    return { route: 'me' };
  }

  @Get(':id')
  @Version('1')
  find(ctx: Ctx<':id'>) {
    return { route: 'find', id: ctx.params.id };
  }
}

describe('option validation', () => {
  test('defaultVersion is checked like any version', async () => {
    const app = await make([]);
    const uri = (defaultVersion: unknown) =>
      app.enableVersioning({ type: 'uri', defaultVersion } as VersioningOptions);

    expect(() => uri([])).toThrow(
      /enableVersioning\(\{ defaultVersion \}\): the version list is empty/,
    );
    expect(() => uri(2)).toThrow(/version 2 must be .* \(write it as a string: '2'\)/);
    expect(() => uri('a/b')).toThrow(/version 'a\/b' must be/);
    expect(() => uri(['1', '*'])).toThrow(/version '\*' must be/);
  });

  test('prefixes and versions must be URL-safe path text', async () => {
    const app = await make([]);

    for (const bad of ['a b', 'a?b', 'a#b', 'a%20b', '.', '..', 'api/..'])
      expect(() => app.setGlobalPrefix(bad)).toThrow(/use a literal path of URL-safe text/);

    for (const bad of ['.', '..', 'a b', 'a?', '%41'])
      expect(() => Version(bad)).toThrow(/must be VERSION_NEUTRAL or text/);
  });

  test('a bare RouterModule import names the fix', async () => {
    const app = await make([], () => {}, [RouterModule]);

    await expect(app.init()).rejects.toThrow(
      /RouterModule must be imported as RouterModule.register\(\[...routes\]\)/,
    );
  });
});

describe('a literal versioned path over a param route', () => {
  for (const type of ['header', 'custom'] as const) {
    test(`another version still reaches the param route (${type})`, async () => {
      const versioning: VersioningOptions =
        type === 'header'
          ? { type, header: 'x-v' }
          : { type, extractor: (req) => req.headers.get('x-v') ?? undefined };
      const app = await make([Users], (a) => a.enableVersioning(versioning));
      const as = async (v: string) =>
        app.handle('/users/me', { headers: { 'x-v': v } }).then(async (r) => ({
          status: r.status,
          body: r.status === 200 ? await r.json() : undefined,
        }));

      expect(await as('2')).toEqual({ status: 200, body: { route: 'me' } });
      expect(await as('1')).toEqual({ status: 200, body: { route: 'find', id: 'me' } });
      expect((await as('3')).status).toBe(404);
      const server = await listenLocal(app);
      const res = await fetch(new URL('/users/me', server.url), { headers: { 'x-v': '1' } });

      expect(await res.json()).toEqual({ route: 'find', id: 'me' });
    });
  }
});

describe('module middleware under a RouterModule path', () => {
  test("a module's patterns cover its tree path, with the prefix and versions", async () => {
    const tag = (ctx: Context, next: Next) => {
      const res = next() as Response;

      res.headers.set('x-auth', 'checked');

      return res;
    };

    @Controller('admin')
    class Admin {
      @Get()
      @Version('1')
      list() {
        return 'admin';
      }
    }
    @Module({ controllers: [Admin] })
    class AdminModule implements ConfiguresMiddleware {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(tag).forRoutes('admin');
      }
    }
    const app = await make(
      [],
      (a) => {
        a.setGlobalPrefix('api');
        a.enableVersioning({ type: 'uri' });
      },
      [AdminModule, RouterModule.register([{ path: 'internal', module: AdminModule }])],
    );
    const res = await app.handle('/api/v1/internal/admin');

    expect(await res.text()).toBe('admin');
    expect(res.headers.get('x-auth')).toBe('checked');
  });
});

describe('a custom extractor that fails', () => {
  class Broken extends Error {}
  @Catch(Broken)
  class BrokenFilter implements ExceptionFilter {
    catch() {
      return Response.json({ broken: true }, { status: 418 });
    }
  }

  async function start(extractor: (req: Request) => unknown) {
    const app = await make(
      [Users],
      (a) => {
        a.enableVersioning({ type: 'custom', extractor: extractor as never });
        a.useGlobalFilters(new BrokenFilter());
        a.use((ctx: Context, next: Next) => {
          const res = next() as Response;

          res.headers.set('x-global', '1');

          return res;
        });
      },
      [LoggerModule.forRoot(testLoggerOptions())],
    );

    await app.init();

    return { app, logs: captureLogs(app.get(Logger)) };
  }

  test('a throw goes through middleware, filters and the access log', async () => {
    const { app, logs } = await start(() => {
      throw new Broken('no version for you');
    });
    const res = await app.handle('/users/1');

    expect(res.status).toBe(418);
    expect(await res.json()).toEqual({ broken: true });
    expect(res.headers.get('x-global')).toBe('1');
    expect(logs.find('GET /users/1 418')).toBeDefined();
  });

  test('an unhandled throw is a logged, observed 500', async () => {
    const { app, logs } = await start(() => {
      throw new Error('extractor bug');
    });
    const res = await app.handle('/users/1');

    expect(res.status).toBe(500);
    expect(res.headers.get('x-global')).toBe('1');
    expect(logs.find('GET /users/1 500')?.level).toBe('error');
  });

  test('numbers are versions; other values are the extractor’s bug', async () => {
    const { app } = await start((req) => (req.url.endsWith('/1') ? 1 : { v: 1 }));

    expect(await (await app.handle('/users/1')).json()).toEqual({ route: 'find', id: '1' });
    expect((await app.handle('/users/2')).status).toBe(500);
  });
});

describe('@Cors() across versions', () => {
  test('different settings on one path and method fail the boot', async () => {
    @Controller('c')
    class C {
      @Get()
      @Version('1')
      @Cors({ origin: 'https://a.example' })
      one() {}

      @Get()
      @Version('2')
      @Cors({ origin: 'https://b.example' })
      two() {}
    }
    const app = await make([C], (a) => a.enableVersioning({ type: 'header', header: 'x-v' }));

    await expect(app.init()).rejects.toThrow(
      /GET \/c: C.two and C.one serve versions of one route with different @Cors\(\) settings/,
    );
  });

  test('the same settings are fine', async () => {
    @Controller('c')
    @Cors({ origin: 'https://a.example' })
    class C {
      @Get()
      @Version('1')
      one() {
        return 1;
      }
      @Get()
      @Version('2')
      two() {
        return 2;
      }
    }
    const app = await make([C], (a) => a.enableVersioning({ type: 'header', header: 'x-v' }));

    expect(await (await app.handle('/c', { headers: { 'x-v': '2' } })).text()).toBe('2');
  });
});

describe('OpenAPI operation ids', () => {
  test('SDK-safe by default; the factory gets the version', async () => {
    @Controller('p')
    class P {
      @Get()
      @Version('1.1')
      list() {
        return [];
      }
    }
    const app = await make([P], (a) => a.enableVersioning({ type: 'uri' }));

    expect(OpenApiModule.createDocument(app).paths['/v1.1/p']!.get!.operationId).toBe(
      'P_list_v1_1',
    );
    const seen: unknown[] = [];

    OpenApiModule.createDocument(app, {
      operationIdFactory: (c, h, m, v) => {
        seen.push(v);

        return `${c}${h}${m}`;
      },
    });
    expect(seen).toEqual(['1.1']);
  });
});
