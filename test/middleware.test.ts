import { describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  Module,
  Mount,
  UnauthorizedException,
  UseGuards,
  inject,
  InjectionToken,
  type Application,
  type CanActivate,
  type Class,
  type ConfiguresMiddleware,
  type DynamicModule,
  type Context,
  type Ctx,
  type Middleware,
  type MiddlewareConsumer,
  type MiddlewareFunction,
  type Next,
} from 'bunavel';
import { rawGet, rawRequest, type RawResponse, type RawTarget } from './fixtures/raw-http';
import { listenLocal } from './fixtures/listen';

const log: string[] = [];

@Injectable()
class Clock {
  now() {
    return 'tick';
  }
}

@Injectable()
class Stamp implements Middleware {
  private readonly clock = inject(Clock);
  async use(_ctx: Context, next: Next) {
    log.push('stamp');
    const res = await next();

    res.headers.set('x-stamp', this.clock.now());

    return res;
  }
}

const tag =
  (name: string): MiddlewareFunction =>
  (_ctx, next) => {
    log.push(name);

    return next();
  };

class Deny implements CanActivate {
  canActivate() {
    log.push('guard');

    return false;
  }
}

@Controller('/cats')
class Cats {
  @Get('/')
  list() {
    log.push('handler');

    return ['tom'];
  }
  @Get('/:id')
  one(ctx: Ctx<'/:id'>) {
    return { id: ctx.params.id };
  }
  @Get('/secret/vault')
  @UseGuards(Deny)
  vault() {
    return 'never';
  }
}

@Controller('/dogs')
class Dogs {
  @Get('/')
  list() {
    log.push('dogs');

    return ['rex'];
  }
}

@Mount()
class Upstream {
  readonly path = '/up';
  fetch() {
    return new Response('upstream');
  }
}

function app(
  configure: (consumer: MiddlewareConsumer) => void,
  extra: { providers?: unknown[] } = {},
) {
  @Module({
    controllers: [Cats, Dogs],
    providers: [Clock, Upstream, ...((extra.providers as never[]) ?? [])],
  })
  class AppModule implements ConfiguresMiddleware {
    configure(consumer: MiddlewareConsumer) {
      configure(consumer);
    }
  }

  return Bunavel.create(AppModule);
}

/** Send a raw request line (fetch would normalize '..' and encodings away); resolves the status. */
async function rawStatus(server: RawTarget, target: string): Promise<number> {
  return (await rawRequest(server, rawGet(target))).status;
}

const rawResponse = (server: RawTarget, target: string) => rawRequest(server, rawGet(target));

const tagged = (res: Response) => {
  res.headers.set('x-global', '1');

  return res;
};

const run = async (a: Awaited<ReturnType<typeof app>>, path: string, init?: RequestInit) => {
  log.length = 0;

  return a.handle(path, init);
};

describe('module middleware', () => {
  test('class middleware resolves through DI and wraps only the targeted controller', async () => {
    const a = await app((c) => c.apply(Stamp).forRoutes(Cats));
    const cats = await run(a, '/cats');

    expect(cats.headers.get('x-stamp')).toBe('tick');
    expect(log).toEqual(['stamp', 'handler']);
    const dogs = await run(a, '/dogs');

    expect(dogs.headers.get('x-stamp')).toBeNull();
    expect(log).toEqual(['dogs']);
  });

  test('runs in order: app.use(), then configure order, then guards', async () => {
    const a = await app((c) => {
      c.apply(tag('a'), tag('b')).forRoutes('*');
      c.apply(tag('c')).forRoutes(Cats);
    });

    a.use(tag('global'));
    await run(a, '/cats/secret/vault');
    expect(log).toEqual(['global', 'a', 'b', 'c', 'guard']);
  });

  test('a middleware can answer early; nothing after it runs', async () => {
    const a = await app((c) =>
      c
        .apply(
          (ctx: Context) =>
            ctx.headers.get('x-key') ? undefined : new Response('no key', { status: 401 }),
          tag('after'),
        )
        .forRoutes(Cats),
    );
    const res = await run(a, '/cats');

    expect(res.status).toBe(401);
    expect(await res.text()).toBe('no key');
    expect(log).toEqual([]);
  });

  test('next() returns error responses too, so headers can be added to a 403', async () => {
    const a = await app((c) => c.apply(Stamp).forRoutes(Cats));
    const res = await run(a, '/cats/secret/vault');

    expect(res.status).toBe(403);
    expect(res.headers.get('x-stamp')).toBe('tick');
  });

  test('an HttpException thrown in middleware becomes its response; outer middleware still see it', async () => {
    const a = await app((c) =>
      c
        .apply(Stamp, () => {
          throw new UnauthorizedException();
        })
        .forRoutes(Cats),
    );
    const res = await run(a, '/cats');

    expect(res.status).toBe(401);
    expect(res.headers.get('x-stamp')).toBe('tick');
  });

  test('Express-style next() without returning it uses the downstream response', async () => {
    const a = await app((c) =>
      c
        .apply((_ctx: Context, next: Next) => {
          void next();
        })
        .forRoutes(Cats),
    );
    const res = await run(a, '/cats');

    expect(await res.json()).toEqual(['tom']);
  });

  test('ctx.header() set before next() lands on the handler response', async () => {
    const a = await app((c) =>
      c
        .apply((ctx: Context, next: Next) => {
          ctx.header('x-before', '1');

          return next();
        })
        .forRoutes(Cats),
    );

    expect((await run(a, '/cats')).headers.get('x-before')).toBe('1');
  });

  test('neither answering nor calling next(), or calling next() twice, is a 500', async () => {
    const original = console.error;

    console.error = () => {};

    try {
      const silent = await app((c) => c.apply(function forgetful() {}).forRoutes('/cats'));

      expect((await run(silent, '/cats')).status).toBe(500);
      const twice = await app((c) =>
        c
          .apply(async (_ctx: Context, next: Next) => {
            await next();

            return next();
          })
          .forRoutes('/cats'),
      );

      expect((await run(twice, '/cats')).status).toBe(500);
    } finally {
      console.error = original;
    }
  });

  test('path patterns: exact, :param, trailing wildcard (path and below), method, exclude', async () => {
    const hits = async (configure: (c: MiddlewareConsumer) => void) => {
      const a = await app(configure);
      const out: string[] = [];

      for (const p of ['/cats', '/cats/1', '/cats/secret/vault', '/dogs']) {
        const res = await run(a, p);

        if (res.headers.get('x-stamp')) out.push(p);
      }

      return out;
    };

    expect(await hits((c) => c.apply(Stamp).forRoutes('/cats'))).toEqual(['/cats']);
    expect(await hits((c) => c.apply(Stamp).forRoutes('cats/:id'))).toEqual(['/cats/1']);
    expect(await hits((c) => c.apply(Stamp).forRoutes('/cats/*'))).toEqual([
      '/cats',
      '/cats/1',
      '/cats/secret/vault',
    ]);
    expect(await hits((c) => c.apply(Stamp).forRoutes('/cats/{*rest}'))).toEqual([
      '/cats',
      '/cats/1',
      '/cats/secret/vault',
    ]);
    expect(await hits((c) => c.apply(Stamp).forRoutes({ path: '/dogs', method: 'POST' }))).toEqual(
      [],
    );
    expect(
      await hits((c) =>
        c.apply(Stamp).exclude('/cats/:id', { path: '/dogs', method: 'GET' }).forRoutes('*'),
      ),
    ).toEqual(['/cats', '/cats/secret/vault']);
  });

  test('module middleware applies to mounts; path targets also cover matching 404s', async () => {
    const all = await app((c) => c.apply(Stamp).forRoutes('*'));
    const up = await run(all, '/up/anything');

    expect(await up.text()).toBe('upstream');
    expect(up.headers.get('x-stamp')).toBe('tick');
    expect((await run(all, '/nope')).headers.get('x-stamp')).toBe('tick');

    const scoped = await app((c) => c.apply(Stamp).forRoutes('/cats/*'));

    expect((await run(scoped, '/nope')).headers.get('x-stamp')).toBeNull();
  });

  test('a CORS-style catch-all answers preflights for paths without an OPTIONS route', async () => {
    const cors: MiddlewareFunction = (ctx, next) =>
      ctx.req.method === 'OPTIONS'
        ? new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*' } })
        : next();
    const a = await app((c) => c.apply(cors).forRoutes({ path: '*', method: 'OPTIONS' }));
    const pre = await run(a, '/cats', { method: 'OPTIONS' });

    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('*');
    expect((await run(a, '/nope')).status).toBe(404); // GET 404s untouched
  });

  test('a body-reading middleware in front of a mount leaves the body for the mount', async () => {
    @Mount()
    class Echo {
      readonly path = '/echo';
      async fetch(req: Request) {
        return new Response(await req.text());
      }
    }
    let seen: unknown;
    const a = await app(
      (c) =>
        c
          .apply(async (ctx: Context, next: Next) => {
            seen = await ctx.readBody();

            return next();
          })
          .forRoutes(Echo),
      { providers: [Echo] },
    );
    const res = await run(a, '/echo', { method: 'POST', body: 'hello' });

    expect(await res.text()).toBe('hello');
    expect(seen).toBe('hello');
  });

  test('middleware errors on mounts go through global filters', async () => {
    const a = await app((c) =>
      c
        .apply(() => {
          throw new Error('boom');
        })
        .forRoutes(Upstream),
    );

    a.useGlobalFilters({ catch: () => new Response('filtered', { status: 418 }) });
    expect((await run(a, '/up')).status).toBe(418);
  });

  test('module order: global modules, then the root module, then imports by depth', async () => {
    @Module({ controllers: [Dogs] })
    class Feature {
      configure(c: MiddlewareConsumer) {
        c.apply(tag('feature')).forRoutes('*');
      }
    }
    @Module({ imports: [Feature] })
    class Root {
      configure(c: MiddlewareConsumer) {
        c.apply(tag('root')).forRoutes('*');
      }
    }
    const a = await Bunavel.create(Root);

    await run(a, '/dogs');
    expect(log).toEqual(['root', 'feature', 'dogs']);
  });

  test('a dynamic module imported twice configures once per registration', async () => {
    const dyn = tag('dyn');

    @Module({})
    class Dyn {
      static with(name: string): DynamicModule {
        return { module: Dyn, providers: [{ provide: new InjectionToken(name), useValue: name }] };
      }
      configure(c: MiddlewareConsumer) {
        c.apply(dyn).forRoutes('*');
      }
    }
    @Module({ imports: [Dyn.with('a'), Dyn.with('b')], controllers: [Dogs] })
    class Root {}
    const a = await Bunavel.create(Root);

    await run(a, '/dogs');
    expect(log).toEqual(['dyn', 'dyn', 'dogs']);
  });

  test('each registration of a dynamic module keeps its own targets', async () => {
    const PATH = new InjectionToken<string>('path');
    const limit = tag('limit');

    @Module({})
    class Limit {
      private readonly path = inject(PATH);
      static forPath(path: string): DynamicModule {
        return { module: Limit, providers: [{ provide: PATH, useValue: path }] };
      }
      configure(c: MiddlewareConsumer) {
        c.apply(limit).forRoutes(this.path);
      }
    }
    @Module({
      imports: [Limit.forPath('/cats'), Limit.forPath('/dogs')],
      controllers: [Cats, Dogs],
    })
    class Root {}
    const a = await Bunavel.create(Root);

    await run(a, '/cats');
    expect(log).toEqual(['limit', 'handler']);
    await run(a, '/dogs');
    expect(log).toEqual(['limit', 'dogs']);
  });

  test('a class with use as an instance field works; forRoutes accepts a @Mount() class', async () => {
    class Field {
      use = (_ctx: Context, next: Next) => {
        log.push('field');

        return next();
      };
    }
    const a = await app((c) => c.apply(Field).forRoutes(Upstream, Cats));

    await run(a, '/up');
    expect(log).toEqual(['field']);
  });

  test('a function whose source starts with "class" is not mistaken for a class', async () => {
    const a = await app(() => {});

    // oxlint-disable-next-line typescript/no-unused-vars
    a.use((classCtx: Context) => new Response('early'));
    expect(await (await a.handle('/cats')).text()).toBe('early');
  });

  test('next() after the middleware already finished returns a 500 and skips the handler', async () => {
    let late: (() => Response | Promise<Response>) | undefined;
    const a = await app((c) =>
      c
        .apply((_ctx: Context, next: Next) => {
          late = next;

          return new Response('mine');
        })
        .forRoutes(Cats),
    );

    expect(await (await run(a, '/cats')).text()).toBe('mine');
    const original = console.error;

    console.error = () => {};

    try {
      expect((await late!()).status).toBe(500);
    } finally {
      console.error = original;
    }

    expect(log).toEqual([]);
  });

  test('a non-native thenable result is awaited, not serialized', async () => {
    const thenable: MiddlewareFunction = (_ctx, next) => {
      // oxlint-disable-next-line unicorn/no-thenable -- deliberately a non-native thenable
      const result = { then: (ok: (v: unknown) => void) => ok(next()) };

      return result;
    };

    const a = await app((c) => c.apply(thenable).forRoutes(Cats));

    expect(await (await run(a, '/cats')).json()).toEqual(['tom']);
  });

  test('a target that matches no routes warns at boot', async () => {
    const warnings: string[] = [];
    const original = console.warn;

    console.warn = (m: string) => void warnings.push(m);

    try {
      await (await app((c) => c.apply(Stamp).forRoutes('/cats', '/birds'))).init();
    } finally {
      console.warn = original;
    }

    expect(warnings).toEqual([expect.stringContaining("forRoutes('/birds') matches no routes")]);
  });

  test('on mounts, path targets and excludes match the request path', async () => {
    const auth: MiddlewareFunction = () => new Response(null, { status: 401 });
    const a = await app((c) =>
      c.apply(auth).exclude('/up/session', '/up/public/*').forRoutes('/up/*'),
    );

    expect((await run(a, '/up')).status).toBe(401);
    expect((await run(a, '/up/x')).status).toBe(401);
    expect((await run(a, '/up/session')).status).toBe(200);
    expect((await run(a, '/up/public/logo.png')).status).toBe(200);
    expect((await run(a, '/cats')).status).toBe(200); // not targeted

    // ':param' means one segment, on a mount exactly as on a controller.
    const b = await app((c) => c.apply(auth).forRoutes('/:page'));

    expect((await run(b, '/up')).status).toBe(401);
    expect((await run(b, '/up/')).status).toBe(401);
    expect((await run(b, '/up/x')).status).toBe(200);
  });

  test('a root mount: path-scoped middleware applies to the paths it serves', async () => {
    @Mount()
    class Site {
      readonly path = '/';
      fetch() {
        return new Response('site');
      }
    }
    @Module({ controllers: [Dogs], providers: [Site] })
    class Root {
      configure(c: MiddlewareConsumer) {
        c.apply(() => new Response(null, { status: 401 })).forRoutes('/admin/*');
      }
    }
    const a = await Bunavel.create(Root);

    expect((await a.handle('/admin/anything')).status).toBe(401);
    expect((await a.handle('/about')).status).toBe(200);
    expect((await a.handle('/dogs')).status).toBe(200);
  });

  test('a GET target also covers HEAD, on controllers and mounts alike', async () => {
    const auth: MiddlewareFunction = () => new Response(null, { status: 401 });
    const a = await app((c) =>
      c.apply(auth).forRoutes({ path: '/up', method: 'GET' }, { path: '/cats', method: 'GET' }),
    );

    expect((await run(a, '/up', { method: 'HEAD' })).status).toBe(401);
    expect((await run(a, '/cats', { method: 'HEAD' })).status).toBe(401);
    expect((await run(a, '/up', { method: 'POST' })).status).toBe(200);
  });

  test('every module class gets lifecycle hooks, configure() or not', async () => {
    const hooks: string[] = [];

    @Module({ controllers: [Dogs] })
    class Plain {
      onModuleInit() {
        hooks.push('plain');
      }
      onModuleDestroy() {
        hooks.push('plain:destroy');
      }
    }
    @Module({ imports: [Plain] })
    class Root {
      configure(c: MiddlewareConsumer) {
        c.apply(tag('x')).forRoutes(Dogs);
      }
      onModuleInit() {
        hooks.push('root');
      }
      onModuleDestroy() {
        hooks.push('root:destroy');
      }
    }
    const a = await Bunavel.create(Root);

    await a.init();
    await a.close();
    // Imports initialize first and are destroyed last, like their providers.
    expect(hooks).toEqual(['plain', 'root', 'root:destroy', 'plain:destroy']);
  });

  test('path excludes also apply to unrouted requests', async () => {
    const auth: MiddlewareFunction = () => new Response(null, { status: 401 });
    const a = await app((c) => c.apply(auth).exclude('/public/*').forRoutes('*'));

    expect((await run(a, '/public/missing')).status).toBe(404);
    expect((await run(a, '/elsewhere')).status).toBe(401);
  });

  test('reading a body that is already consumed rejects instead of throwing (mounts)', async () => {
    @Mount()
    class Sink {
      readonly path = '/sink';
      fetch() {
        return new Response('ok');
      }
    }
    let outcome = '';
    const a = await app(
      (c) =>
        c
          .apply(async (ctx: Context, next: Next) => {
            await ctx.req.text();
            await ctx.readBody().then(
              () => (outcome = 'read'),
              () => (outcome = 'rejected'),
            );

            return next();
          })
          .forRoutes(Sink),
      { providers: [Sink] },
    );

    await run(a, '/sink', { method: 'POST', body: 'x' });
    expect(outcome).toBe('rejected');
  });

  test('a class-based global filter that needs an imported provider does not break boot', async () => {
    @Injectable()
    class FeatureLogger {}
    @Module({ providers: [FeatureLogger], exports: [FeatureLogger], controllers: [Dogs] })
    class Feature {}
    @Module({ imports: [Feature], controllers: [Cats] })
    class Root {}
    class LoggingFilter {
      readonly logger = inject(FeatureLogger);
      catch() {
        return new Response('filtered', { status: 418 });
      }
    }
    const a = await Bunavel.create(Root);

    a.useGlobalFilters(LoggingFilter);
    a.use(() => {
      throw new Error('boom');
    });
    await expect(a.init()).resolves.toBeUndefined();
    expect((await a.handle('/nope')).status).toBe(418); // the filter applies to 404 middleware
  });

  test('no false "matches no routes" warnings', async () => {
    @Mount()
    class Off {
      readonly path = null;
      fetch() {
        return new Response('');
      }
    }
    const warnings: string[] = [];
    const original = console.warn;

    console.warn = (m: string) => void warnings.push(m);

    try {
      const a = await app(
        (c) => {
          c.apply(Stamp).forRoutes('*', Cats);
          c.apply(Stamp).forRoutes(Cats, '/cats/*');
          c.apply(Stamp).exclude({ path: '/dogs', method: 'GET' }).forRoutes(Dogs);
          c.apply(Stamp).forRoutes({ path: '*', method: 'OPTIONS' });
          c.apply(Stamp).forRoutes(Off);
        },
        { providers: [Off] },
      );

      a.use(tag('global'));
      await a.init();
    } finally {
      console.warn = original;
    }

    expect(warnings).toEqual([]);
  });

  test("class middleware in each dynamic registration gets that registration's providers", async () => {
    const KEY = new InjectionToken<string>('key');

    @Injectable()
    class KeyCheck implements Middleware {
      private readonly key = inject(KEY);
      use(_ctx: Context, next: Next) {
        log.push(this.key);

        return next();
      }
    }
    @Module({})
    class Key {
      static forRoot(key: string): DynamicModule {
        return { module: Key, providers: [{ provide: KEY, useValue: key }] };
      }
      configure(c: MiddlewareConsumer) {
        c.apply(KeyCheck).forRoutes('*');
      }
    }
    @Module({ imports: [Key.forRoot('a'), Key.forRoot('b')], controllers: [Dogs] })
    class Root {}
    const a = await Bunavel.create(Root);

    await run(a, '/dogs');
    expect([...log].sort()).toEqual(['a', 'b', 'dogs']);
  });

  test('readBody() started before next() on a mount still reads the body', async () => {
    @Mount()
    class Echo2 {
      readonly path = '/echo2';
      async fetch(req: Request) {
        return new Response(await req.text());
      }
    }
    let seen: unknown;
    const a = await app(
      (c) =>
        c
          .apply(async (ctx: Context, next: Next) => {
            const body = ctx.readBody();
            const res = await next();

            seen = await body;

            return res;
          })
          .forRoutes(Echo2),
      { providers: [Echo2] },
    );

    expect(await (await run(a, '/echo2', { method: 'POST', body: 'hi' })).text()).toBe('hi');
    expect(seen).toBe('hi');
  });

  test('a late second next() returns a 500 instead of throwing', async () => {
    let late: (() => Response | Promise<Response>) | undefined;
    const a = await app((c) =>
      c
        .apply((_ctx: Context, next: Next) => {
          late = next;

          return next();
        })
        .forRoutes(Cats),
    );

    await run(a, '/cats');
    const original = console.error;

    console.error = () => {};

    try {
      expect((await late!()).status).toBe(500);
    } finally {
      console.error = original;
    }
  });

  test('a global filter root cannot resolve is skipped for 404/mount middleware, with a warning', async () => {
    @Injectable()
    class Hidden {}
    @Module({ providers: [Hidden], controllers: [Dogs] })
    class Feature {}
    @Module({ imports: [Feature] })
    class Root {}
    class NeedsHidden {
      readonly hidden = inject(Hidden);
      catch() {
        return new Response('filtered', { status: 418 });
      }
    }
    const warnings: string[] = [];
    const original = console.warn;

    console.warn = (m: string) => void warnings.push(m);

    try {
      const a = await Bunavel.create(Root);

      a.useGlobalFilters(NeedsHidden);
      a.use(() => {
        throw new ForbiddenException();
      });
      await expect(a.init()).resolves.toBeUndefined();
      expect((await a.handle('/nope')).status).toBe(403);
    } finally {
      console.warn = original;
    }

    expect(warnings).toEqual([expect.stringContaining('Global filter NeedsHidden')]);
  });

  test('a malformed Host header on an unrouted request is a 404, not a 500', async () => {
    const auth: MiddlewareFunction = () => new Response(null, { status: 401 });
    const a = await app((c) => c.apply(auth).exclude('/public/*').forRoutes('*'));
    const server = await listenLocal(a);

    try {
      for (const host of ['a b', '[', '']) {
        const at = (path: string) =>
          fetch(new URL(path, server.url), { headers: { host } }).then((r) => r.status);

        expect(await at('/public/x')).toBe(404); // excluded: plain 404
        expect(await at('/nope')).toBe(401); // middleware ran
        // A relative req.url can't be steered by a URL in the query string.
        expect(await at('/nope?next=http://e/public/a')).toBe(401);
      }
    } finally {
      await a.close();
    }
  });

  describe('request-path semantics (security)', () => {
    const auth: MiddlewareFunction = () => new Response(null, { status: 401 });

    /** Raw HTTP: fetch would normalize '..' and encodings away before sending. */
    const send = (server: RawTarget, head: string) => rawRequest(server, head);
    const statusOf = (res: RawResponse) => res.status;

    async function live(
      root: Class,
      fn: (server: RawTarget) => Promise<void>,
      setup?: (a: Application) => void,
    ) {
      const a = await Bunavel.create(root);

      setup?.(a);
      const server = await listenLocal(a);

      try {
        await fn(server);
      } finally {
        await a.close();
      }
    }

    @Mount()
    class Pub {
      readonly path = '/public';
      fetch() {
        return new Response('public');
      }
    }
    @Mount()
    class Adm {
      readonly path = '/admin';
      fetch() {
        return new Response('admin');
      }
    }

    test('dot segments cannot cross mounts when the middleware was decided at boot', async () => {
      @Module({ providers: [Pub, Adm] })
      class Root {
        configure(c: MiddlewareConsumer) {
          c.apply(auth).forRoutes('/admin/*');
        }
      }
      await live(Root, async (server) => {
        expect(await rawStatus(server, '/admin/x')).toBe(401);
        expect(await rawStatus(server, '/public/x')).toBe(200);

        // Refused by the '/public' mount, then handled as a 404 for the normalized '/admin/x',
        // where the '/admin/*' middleware applies.
        for (const target of [
          '/public/../admin/x',
          '/public/%2e%2e/admin/x',
          '/public/..\\admin\\x',
        ]) {
          expect({ target, status: await rawStatus(server, target) }).toEqual({
            target,
            status: 401,
          });
        }
      });
    });

    test('a missing or malformed Host header cannot smuggle unresolved dot segments', async () => {
      @Module({ providers: [Pub, Adm] })
      class Root {
        configure(c: MiddlewareConsumer) {
          c.apply(auth).exclude('/public/*').forRoutes('*');
        }
      }
      await live(Root, async (server) => {
        const ok = 'GET /public/a HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n';

        expect(statusOf(await send(server, ok))).toBe(200);

        for (const head of [
          'GET /public/../admin HTTP/1.1\r\nHost:\r\nConnection: close\r\n\r\n',
          'GET /public/../admin HTTP/1.0\r\n\r\n',
        ]) {
          expect({ head, status: statusOf(await send(server, head)) }).toEqual({
            head,
            status: 404,
          });
        }
      });
    });

    test('controller params cannot be steered by dot segments, backslashes or fragments', async () => {
      @Controller('/files')
      class Files {
        @Get('/:bucket/:key')
        get() {
          return 'file';
        }
      }
      @Module({ controllers: [Files] })
      class Root {
        configure(c: MiddlewareConsumer) {
          c.apply(auth).forRoutes('/files/private/*');
        }
      }
      await live(
        Root,
        async (server) => {
          expect(await rawStatus(server, '/files/private/x')).toBe(401);
          expect(await rawStatus(server, '/files/public/x')).toBe(200);

          // Refused (params don't match the normalized path), then handled as a 404: 401 where
          // the normalized path is still under '/files/private/', a plain 404 otherwise.
          for (const [target, expected] of [
            ['/files/private/..\\public\\x', 404],
            ['/files/private/%2e%2e%5cpublic', 401],
            ['/files/private/public#secret', 401],
          ] as const) {
            const raw = await rawResponse(server, target);

            expect({ target, status: statusOf(raw) }).toEqual({ target, status: expected });
            // Refused requests still go through app.use() middleware (404 handling).
            expect(raw.headers['x-global']).toBe('1');
          }
        },
        (a) =>
          a.use((_ctx: Context, next: Next) => {
            const res = next();

            return res instanceof Promise ? res.then(tagged) : tagged(res);
          }),
      );
    });

    test('a route no targeted middleware reaches still refuses paths that normalize elsewhere', async () => {
      @Controller('/u')
      class Pairs {
        @Get('/:id/:key')
        get() {
          return 'pair';
        }
      }
      @Module({ controllers: [Pairs] })
      class Root {
        configure(c: MiddlewareConsumer) {
          c.apply(auth).forRoutes('/u/:id');
        }
      }
      await live(Root, async (server) => {
        expect(await rawStatus(server, '/u/a/b')).toBe(200);
        expect(await rawStatus(server, '/u/a%23b/c')).toBe(200);
        expect(await rawStatus(server, '/u/x')).toBe(401);

        // Bun routes these to '/u/:id/:key', but they normalize to '/u/x' (where the
        // middleware applies) or out of '/u': refused, then handled as that path's 404.
        for (const [target, expected] of [
          ['/u/x#/b', 401],
          ['/u/x?/b', 401],
          ['/u/%2e%2e/b', 404],
          ['/u/..\\x/b', 404],
          // The shortcut that skips reading req.url relies on Bun matching literal segments
          // byte for byte: these must never reach the route.
          ['//u/a/b', 404],
          ['/u//a/b', 404],
          ['/U/a/b', 404],
          ['/%75/a/b', 404],
        ] as const) {
          expect({ target, status: await rawStatus(server, target) }).toEqual({
            target,
            status: expected,
          });
        }
      });
    });

    test('routes Bun names or encodes unusually still work under the strict check', async () => {
      @Controller('/flights')
      class Flights {
        @Get('/:from-:to')
        get() {
          return 'flight';
        }
      }
      @Controller('/a^b')
      class Caret {
        @Get('/:id')
        get() {
          return 'caret';
        }
      }
      @Module({ controllers: [Flights, Caret] })
      class Root {
        configure(c: MiddlewareConsumer) {
          c.apply(auth).forRoutes('/flights/zzz', '/a^b/special');
        }
      }
      let started!: Application;

      await live(
        Root,
        async (server) => {
          expect(await rawStatus(server, '/flights/LAX-SFO')).toBe(200);
          expect((await started.handle('/flights/LAX-SFO')).status).toBe(200);
          expect(await rawStatus(server, '/a^b/1')).toBe(200);
          expect(await rawStatus(server, '/a^b/special')).toBe(401);
        },
        (x) => (started = x),
      );
    });

    test('percent-encoding cannot dodge an include', async () => {
      const a = await app((c) => c.apply(auth).forRoutes('/up/admin/*'));

      expect((await run(a, '/up/admin/secret')).status).toBe(401);
      expect((await run(a, '/up/%61dmin/secret')).status).toBe(401);
      expect((await run(a, '/up/other')).status).toBe(200);
    });

    test('percent-encoding cannot claim an exclude', async () => {
      const a = await app((c) => c.apply(auth).exclude('/up/public/*').forRoutes(Upstream));

      expect((await run(a, '/up/public/x')).status).toBe(200);
      expect((await run(a, '/up/%70ublic/x')).status).toBe(401);
    });

    test('an encoded pattern matches every encoding of the same path', async () => {
      const a = await app((c) => c.apply(auth).forRoutes('/up/caf%C3%A9/*', '/up/my%20docs/*'));

      for (const p of ['/up/caf%C3%A9/x', '/up/caf%c3%a9/x', '/up/my%20doc%73/x']) {
        expect({ p, status: (await run(a, p)).status }).toEqual({ p, status: 401 });
      }

      expect((await run(a, '/up/other')).status).toBe(200);
    });

    test("':param' matches any request segment, including a literal '*'", async () => {
      const a = await app((c) => c.apply(auth).forRoutes('/up/users/:id'));

      expect((await run(a, '/up/users/7')).status).toBe(401);
      expect((await run(a, '/up/users/*')).status).toBe(401);
      expect((await run(a, '/up/users/7/x')).status).toBe(200);
    });

    test('a path target narrower than a controller definition is checked per request', async () => {
      @Controller('/files')
      class Files {
        @Get('/:bucket/:key')
        get() {
          return 'file';
        }
      }
      const warnings: string[] = [];
      const original = console.warn;

      console.warn = (m: string) => void warnings.push(m);

      try {
        @Module({ controllers: [Files] })
        class Root {
          configure(c: MiddlewareConsumer) {
            c.apply(auth).forRoutes('/files/private/*');
          }
        }
        const a = await Bunavel.create(Root);

        expect((await a.handle('/files/private/x')).status).toBe(401);
        expect((await a.handle('/files/public/x')).status).toBe(200);
      } finally {
        console.warn = original;
      }

      expect(warnings).toEqual([]);
    });

    test('an empty segment does not satisfy a :param exclude', async () => {
      const a = await app((c) => c.apply(auth).exclude('/up/:tenant/:page').forRoutes(Upstream));

      expect((await run(a, '/up/t/p')).status).toBe(200);
      expect((await run(a, '/up//x')).status).toBe(401);
    });

    test('a HEAD target applies to HEAD requests on a GET controller route', async () => {
      const a = await app((c) => c.apply(auth).forRoutes({ path: '/cats', method: 'HEAD' }));

      expect((await run(a, '/cats', { method: 'HEAD' })).status).toBe(401);
      expect((await run(a, '/cats')).status).toBe(200);
    });

    test('a Host Bun accepts but cannot parse cannot smuggle dot segments; Host-less clients still work', async () => {
      @Module({ providers: [Pub, Adm] })
      class Root {
        configure(c: MiddlewareConsumer) {
          c.apply(auth).exclude('/public/*').forRoutes('*');
        }
      }
      await live(Root, async (server) => {
        for (const [host, target] of [
          ['x:99999', '/public/../admin/a'],
          ['256.1.1.1', '/public/../admin/a'],
          ['host:80:80', '/public/../admin/a'],
          ['x:99999', '/public/..\\admin\\a'],
        ]) {
          const head = `GET ${target} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`;

          expect({ host, status: statusOf(await send(server, head)) }).not.toEqual({
            host,
            status: 200,
          });
        }

        expect(statusOf(await send(server, 'GET /public/a HTTP/1.0\r\n\r\n'))).toBe(200);
      });
    });

    test('a param route cannot be steered by a backslash path while others are path-targeted', async () => {
      @Controller('/x')
      class X {
        @Get('/:id')
        get() {
          return 'x';
        }
      }
      @Module({ controllers: [X], providers: [Adm] })
      class Root {
        configure(c: MiddlewareConsumer) {
          c.apply(auth).forRoutes('/admin/*');
        }
      }
      await live(Root, async (server) => {
        expect(await rawStatus(server, '/x/1')).toBe(200);
        expect(await rawStatus(server, '/x/..\\admin\\secret')).toBe(401);
      });
    });

    test("a ':param' exclude does not cover a named wildcard route's whole subtree", async () => {
      @Controller('/docs')
      class Docs {
        @Get('/*path')
        get() {
          return 'doc';
        }
      }
      @Module({ controllers: [Docs] })
      class Root {
        configure(c: MiddlewareConsumer) {
          c.apply(auth).exclude('/docs/:page').forRoutes('*');
        }
      }
      const a = await Bunavel.create(Root);

      expect((await a.handle('/docs/a')).status).toBe(200);
      expect((await a.handle('/docs/a/b/secret')).status).toBe(401);
    });

    test('an encoded slash cannot dodge an include on a param route', async () => {
      @Controller('/files')
      class Files {
        @Get('/:key')
        get() {
          return 'file';
        }
      }
      @Module({ controllers: [Files] })
      class Root {
        configure(c: MiddlewareConsumer) {
          c.apply(auth).forRoutes('/files/private/*');
        }
      }
      await live(Root, async (server) => {
        expect(await rawStatus(server, '/files/public')).toBe(200);
        expect(await rawStatus(server, '/files/private%2Fsecret.txt')).toBe(401);
        // A malformed escape elsewhere must not switch the re-split off.
        expect(await rawStatus(server, '/files/private%2Fsecret%ff')).toBe(401);
      });
    });

    test('excludes written with characters Bun encodes still match', async () => {
      const a = await app((c) =>
        c.apply(auth).exclude('/up/café/*', '/up/a^b/*').forRoutes(Upstream),
      );

      for (const p of ['/up/café/x', '/up/caf%C3%A9/x', '/up/a^b/x', '/up/a%5Eb/x']) {
        expect({ p, status: (await run(a, p)).status }).toEqual({ p, status: 200 });
      }

      expect((await run(a, '/up/other')).status).toBe(401);
    });

    test("a Host-less '//' path cannot be read differently by a root mount", async () => {
      @Mount()
      class Root404 {
        readonly path = '/';
        fetch(req: Request) {
          return new Response(new URL(req.url, 'http://base').pathname);
        }
      }
      @Module({ providers: [Root404] })
      class Root {
        configure(c: MiddlewareConsumer) {
          c.apply(auth).forRoutes('/admin/*');
        }
      }
      await live(Root, async (server) => {
        expect(statusOf(await send(server, 'GET /admin/x HTTP/1.0\r\n\r\n'))).toBe(401);
        expect(statusOf(await send(server, 'GET //e/admin/x HTTP/1.0\r\n\r\n'))).not.toBe(200);
      });
    });

    test("an excluded ':param' takes a whole segment, encoded slash included", async () => {
      @Controller('/store')
      class Store {
        @Get('/:bucket/:key')
        get() {
          return 'obj';
        }
      }
      @Module({ controllers: [Store] })
      class Root {
        configure(c: MiddlewareConsumer) {
          c.apply(auth).exclude('/store/public/:key').forRoutes('*');
        }
      }
      await live(Root, async (server) => {
        expect(await rawStatus(server, '/store/public/a')).toBe(200);
        expect(await rawStatus(server, '/store/public/a%2Fb')).toBe(200);
        expect(await rawStatus(server, '/store/private/a')).toBe(401);
      });
    });

    test('a long run of slashes is matched in linear time', async () => {
      const a = await app((c) => c.apply(auth).forRoutes('/up/private/*', '/up/a/*', '/up/b/*'));
      const started = performance.now();

      await run(a, `/up/a${'/'.repeat(20_000)}x`);
      // ~10 ms linear vs ~1.5 s with the old regex: generous for slow CI, still catches it.
      expect(performance.now() - started).toBeLessThan(300);
    });

    test('a malformed escape cannot hide a non-ASCII include', async () => {
      @Controller('/files')
      class Files {
        @Get('/:key')
        get() {
          return 'file';
        }
      }
      @Module({ controllers: [Files] })
      class Root {
        configure(c: MiddlewareConsumer) {
          c.apply(auth).forRoutes('/files/café/*');
        }
      }
      await live(Root, async (server) => {
        expect(await rawStatus(server, '/files/caf%c3%a9%2F%73%65%63%72%65%74%ff')).toBe(401);
      });
    });

    test("ctx.params names a multi-colon segment like Bun ('/:from-:to' → to)", () => {
      const params: Ctx<'/flights/:from-:to'>['params'] = { to: 'LAX-SFO' };

      expect(params.to).toBe('LAX-SFO');
    });

    test("'*name' controller wildcards (the path-to-regexp 8 / Express 5 spelling) are allowed", async () => {
      @Controller('/files')
      class Files {
        @Get('/*path')
        get() {
          return 'any';
        }
      }
      @Module({ controllers: [Files] })
      class Root {}
      expect(await (await (await Bunavel.create(Root)).handle('/files/a/b')).text()).toBe('any');
    });
  });

  test('synchronous middleware keeps the route promise-free', async () => {
    const a = await app((c) => c.apply(tag('sync')).forRoutes(Cats));

    await a.init();
    const handler = a.routes()['/cats']!.GET as (req: Request, server: unknown) => unknown;
    const req = Object.assign(new Request('http://localhost/cats'), {
      params: {},
      cookies: new Bun.CookieMap(),
    });
    const out = handler(req, { requestIP: () => null });

    expect(out).toBeInstanceOf(Response);
  });
});

describe('app.use()', () => {
  test('runs on 404s, with cookies, under app.handle() and a live server alike', async () => {
    const a = await app(() => {});

    a.use((ctx: Context, next: Next) => {
      ctx.cookies.set('seen', '1');

      return next();
    });
    const viaHandle = await a.handle('/nope');

    expect(viaHandle.status).toBe(404);
    expect(viaHandle.headers.get('set-cookie')).toContain('seen=1');

    const server = await listenLocal(a);

    try {
      for (const [method, path, status] of [
        ['GET', '/nope', 404],
        ['POST', '/cats', 405], // path exists, method doesn't: also Bun's fetch fallback
      ] as const) {
        const live = await fetch(new URL(path, server.url), { method });

        expect(live.status).toBe(status);
        expect(live.headers.get('set-cookie')).toContain('seen=1');
      }

      const routed = await fetch(new URL('/cats', server.url));

      expect(routed.headers.get('set-cookie')).toContain('seen=1');
    } finally {
      await a.close();
    }
  });

  test('a filter-less 404 middleware can still throw an HttpException', async () => {
    const a = await app(() => {});

    a.use(() => {
      throw new ForbiddenException();
    });
    expect((await a.handle('/nope')).status).toBe(403);
  });

  test('must be called before the app compiles', async () => {
    const a = await app(() => {});

    await a.init();
    expect(() => a.use(tag('late'))).toThrow(/before listen/);
  });

  test('rejects non-middleware with an app.use() message', async () => {
    const a = await app(() => {});

    expect(() => a.use(42 as never)).toThrow(/^app\.use\(\)/);
  });
});

describe('configuration errors', () => {
  test('are reported at configure time or boot', async () => {
    const consumerOf = async (configure: (c: MiddlewareConsumer) => void) =>
      (await app(configure)).init();

    await expect(consumerOf((c) => c.apply(Stamp).forRoutes('/cats/*/x'))).rejects.toThrow(
      /last segment/,
    );
    await expect(consumerOf((c) => c.apply(Clock as never).forRoutes('*'))).rejects.toThrow(
      /use\(ctx, next\)/,
    );
    await expect(consumerOf((c) => c.apply(Stamp).forRoutes(Clock))).rejects.toThrow(
      /not a @Controller/,
    );
    await expect(consumerOf((c) => c.apply().forRoutes('*'))).rejects.toThrow(/at least one/);
    await expect(consumerOf((c) => c.apply(Stamp).forRoutes())).rejects.toThrow(/at least one/);

    for (const bad of ['/admin*', '/cats/**', '/cats/:id(\\d+)']) {
      await expect(consumerOf((c) => c.apply(Stamp).forRoutes(bad))).rejects.toThrow(
        /unsupported pattern/,
      );
    }

    await expect(consumerOf((c) => c.apply(Stamp).forRoutes('/cats/:id?'))).rejects.toThrow(
      /unsupported pattern/,
    );
    await expect(
      consumerOf((c) => c.apply(Stamp).forRoutes({ path: '/cats', method: 'get' as never })),
    ).rejects.toThrow(/method must be/);
  });

  test("a controller route like '/assets/*.png' is rejected (Bun treats it as a plain wildcard)", async () => {
    @Controller('/assets')
    class Assets {
      @Get('/*.png')
      png() {
        return 'png';
      }
    }
    @Module({ controllers: [Assets] })
    class Root {}
    await expect((await Bunavel.create(Root)).init()).rejects.toThrow(
      /wildcard must be the whole final segment/,
    );
  });

  test('the CORS preflight target does not warn in an app without mounts', async () => {
    const warnings: string[] = [];
    const original = console.warn;

    console.warn = (m: string) => void warnings.push(m);

    try {
      @Module({ controllers: [Dogs], providers: [Clock] })
      class Root {
        configure(c: MiddlewareConsumer) {
          c.apply(Stamp).forRoutes({ path: '*', method: 'OPTIONS' });
        }
      }
      await (await Bunavel.create(Root)).init();
    } finally {
      console.warn = original;
    }

    expect(warnings).toEqual([]);
  });

  test('module classes are constructed at create(), before init()', async () => {
    let constructed = false;

    @Module({})
    class Root {
      constructor() {
        constructed = true;
      }
    }
    await Bunavel.create(Root);
    expect(constructed).toBe(true);
  });

  test('configure() must be synchronous', async () => {
    @Module({ controllers: [Cats] })
    class AsyncModule {
      async configure(consumer: MiddlewareConsumer) {
        consumer.apply(Stamp).forRoutes('*');
      }
    }
    const a = await Bunavel.create(AsyncModule);

    await expect(a.init()).rejects.toThrow(/must be synchronous/);
  });
});
