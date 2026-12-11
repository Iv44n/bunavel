import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { BunRequest, Server } from 'bun';
import { connect as tcpConnect } from 'node:net';
import {
  Bunavel,
  Catch,
  Controller,
  Get,
  Injectable,
  InjectionToken,
  Module,
  Mount,
  Post,
  REQUEST,
  RequestScope,
  RequestScopeRequiredError,
  Scope,
  Sse,
  Test,
  UseFilters,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  inject,
  type Application,
  type CanActivate,
  type ConfiguresMiddleware,
  type Ctx,
  type Context,
  type ExceptionFilter,
  type Interceptor,
  type Middleware,
  type MiddlewareConsumer,
  type Mountable,
  type Next,
  type OnRequestDestroy,
} from 'bunavel';
import {
  SubscribeMessage,
  WebSocketGateway,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type WsClient,
} from 'bunavel/ws';
import { Cron, Interval, ScheduleModule } from 'bunavel/schedule';
import { AuthModule, Policy } from 'bunavel/auth';
import { ThrottlerGuard, ThrottlerModule } from 'bunavel/throttler';
import { LOOPBACK, listenLocal } from './fixtures/listen';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let seq = 0;

// ------------------------------------------------------------------ fixtures

/** Request-scoped: reads the request id from the injected REQUEST. */
@Injectable({ scope: Scope.REQUEST })
class RequestInfo implements OnRequestDestroy {
  static destroyed: string[] = [];
  readonly n = ++seq;
  readonly id = inject(REQUEST).headers.get('x-id') ?? 'none';
  readonly seen: string[] = [];
  onRequestDestroy() {
    RequestInfo.destroyed.push(this.id);
  }
}

/** A singleton by declaration that bubbles to request scope through RequestInfo. */
class Greeter {
  readonly info = inject(RequestInfo);
  greet() {
    return `hello ${this.info.id}`;
  }
}

/** Stays a singleton. */
class Counter {
  static created = 0;
  hits = 0;
  constructor() {
    Counter.created++;
  }
}

class ScopedGuard implements CanActivate {
  private readonly info = inject(RequestInfo);
  canActivate(): boolean {
    this.info.seen.push('guard');

    return this.info.id !== 'deny';
  }
}

class ScopedInterceptor implements Interceptor {
  private readonly info = inject(RequestInfo);
  async intercept(_ctx: Context, next: () => Promise<unknown>) {
    this.info.seen.push('interceptor');
    const out = await next();

    return { ...(out as object), interceptedFor: this.info.id };
  }
}

class Boom extends Error {}

@Catch(Boom)
class ScopedFilter implements ExceptionFilter<Boom> {
  private readonly info = inject(RequestInfo);
  catch(): Response {
    return Response.json({ filteredFor: this.info.id, n: this.info.n }, { status: 418 });
  }
}

class ScopedMiddleware implements Middleware {
  private readonly info = inject(RequestInfo);
  use(_ctx: Context, next: Next) {
    this.info.seen.push('middleware');
    const tag = (res: Response) => (res.headers.set('x-middleware-saw', this.info.id), res);
    const res = next();

    return res instanceof Promise ? res.then(tag) : tag(res);
  }
}

@Controller('/scoped')
@UseGuards(ScopedGuard)
@UseInterceptors(ScopedInterceptor)
@UseFilters(ScopedFilter)
class ScopedController {
  static created = 0;
  readonly greeter = inject(Greeter);
  readonly info = inject(RequestInfo);
  readonly counter = inject(Counter);
  constructor() {
    ScopedController.created++;
  }

  @Get('/')
  get() {
    this.info.seen.push('handler');

    return {
      greeting: this.greeter.greet(),
      sameInstance: this.greeter.info === this.info,
      seen: this.info.seen,
      n: this.info.n,
    };
  }

  @Get('/slow')
  async slow() {
    // Overlapping requests interleave here.
    await sleep(Math.random() * 20);
    const before = this.info.id;

    await sleep(Math.random() * 20);

    return { id: this.info.id, before, greeting: this.greeter.greet() };
  }

  @Get('/boom')
  boom() {
    throw new Boom();
  }
}

@Controller('/plain')
class PlainController {
  readonly counter = inject(Counter);

  @Get('/')
  get() {
    return 'plain';
  }
}

@Module({
  providers: [RequestInfo, Greeter, Counter],
  controllers: [ScopedController, PlainController],
})
class ScopedModule implements ConfiguresMiddleware {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(ScopedMiddleware).forRoutes(ScopedController);
  }
}

const get = (app: Application, path: string, id?: string) =>
  app.handle(path, id ? { headers: { 'x-id': id } } : undefined);

// --------------------------------------------------------------------- tests

describe('Scope.REQUEST', () => {
  let app: Application;

  beforeAll(async () => {
    app = await Bunavel.create(ScopedModule);
  });

  test('one instance per request, shared by middleware, guards, interceptors and the handler', async () => {
    const res = await get(app, '/scoped', 'a');

    expect(res.status).toBe(200);
    expect(res.headers.get('x-middleware-saw')).toBe('a');
    const body = (await res.json()) as Record<string, unknown>;

    expect(body).toMatchObject({
      greeting: 'hello a',
      sameInstance: true,
      seen: ['middleware', 'guard', 'interceptor', 'handler'],
      interceptedFor: 'a',
    });
    const again = (await (await get(app, '/scoped', 'b')).json()) as { n: number };

    expect(again.n).not.toBe(body.n);
  });

  test('request-scoped controllers are built per request; singletons they inject are not', async () => {
    const before = ScopedController.created;
    const counters = Counter.created;

    await get(app, '/scoped', 'x');
    await get(app, '/scoped', 'y');
    expect(ScopedController.created - before).toBe(2);
    expect(Counter.created).toBe(counters);
  });

  test('a request-scoped guard can deny', async () => {
    expect((await get(app, '/scoped', 'deny')).status).toBe(403);
  });

  test('request-scoped exception filter keeps its @Catch() types and gets the same instance', async () => {
    const res = await get(app, '/scoped/boom', 'f');

    expect(res.status).toBe(418);
    expect(await res.json()).toMatchObject({ filteredFor: 'f' });
  });

  test('overlapping async requests never see each other’s instances', async () => {
    const ids = Array.from({ length: 100 }, (_, i) => `req-${i}`);
    const results = await Promise.all(
      ids.map(async (id) => (await (await get(app, '/scoped/slow', id)).json()) as object),
    );

    results.forEach((r, i) =>
      expect(r).toEqual({
        id: ids[i],
        before: ids[i],
        greeting: `hello ${ids[i]}`,
        interceptedFor: ids[i],
      }),
    );
  });

  test('onRequestDestroy runs once per request, after the response, including error responses', async () => {
    RequestInfo.destroyed.length = 0;
    await get(app, '/scoped', 'd1');
    await get(app, '/scoped/slow', 'd2');
    await get(app, '/scoped/boom', 'd3');
    await get(app, '/scoped', 'deny');
    expect(RequestInfo.destroyed).toEqual(['d1', 'd2', 'd3', 'deny']);
  });

  test('bubbling: resolving a bubbled singleton outside a request explains the chain', () => {
    expect(() => app.get(Greeter)).toThrow(RequestScopeRequiredError);
    expect(() => app.get(Greeter)).toThrow(/Greeter is request-scoped \(it injects RequestInfo\)/);
    expect(app.get(Counter)).toBeInstanceOf(Counter);
  });

  test('app.resolve() builds request-scoped providers in a scope you control', async () => {
    const scope = new RequestScope({ headers: new Headers({ 'x-id': 'manual' }) });
    const greeter = app.resolve(Greeter, scope);

    expect(greeter.greet()).toBe('hello manual');
    expect(app.resolve(RequestInfo, scope)).toBe(greeter.info);
    expect(app.resolve(Greeter, scope)).toBe(greeter);
    // A fresh scope, fresh instances.
    expect(app.resolve(Greeter, new RequestScope(scope.request))).not.toBe(greeter);
    // Singletons come back as is.
    expect(app.resolve(Counter, scope)).toBe(app.get(Counter));
    RequestInfo.destroyed.length = 0;
    await scope.end();
    await scope.end(); // once
    expect(RequestInfo.destroyed).toEqual(['manual']);
    // An ended scope can't build anything new; a scope argument is required.
    expect(() => app.resolve(Greeter, scope)).toThrow(/request scope has ended/);
    expect(app.resolve(Counter, scope)).toBe(app.get(Counter)); // singletons aren't scope-owned
    expect(() => app.resolve(Greeter, undefined as unknown as RequestScope)).toThrow(
      /needs a RequestScope/,
    );
  });
});

describe('zero cost for routes without request-scoped providers', () => {
  const server = {} as Server<unknown>;

  const call = (app: Application, path: string) => {
    const req = new Request(`http://localhost${path}`) as BunRequest;

    Object.defineProperty(req, 'params', { value: {} });

    return app.routes()[path]!.GET!(req, server);
  };

  @Controller('/sync')
  class SyncController {
    readonly counter = inject(Counter);
    @Get('/')
    get(ctx: Ctx<'/'>) {
      return { scoped: '_scope' in ctx, keys: Object.keys(ctx).includes('_scope') };
    }
  }

  @Module({ providers: [Counter], controllers: [SyncController] })
  class PlainApp {}

  test('an app without scoped providers: sync route stays synchronous, no scope field on Context', async () => {
    const app = await Bunavel.create(PlainApp);
    const out = call(app, '/sync');

    expect(out).toBeInstanceOf(Response);
    expect(await (out as Response).json()).toEqual({ scoped: false, keys: false });
  });

  test('in a mixed app, unscoped routes are compiled exactly as before', async () => {
    @Module({ imports: [PlainApp, ScopedModule] })
    class Mixed {}
    const app = await Bunavel.create(Mixed);
    const plain = call(app, '/sync');

    expect(plain).toBeInstanceOf(Response);
    expect(await (plain as Response).json()).toEqual({ scoped: false, keys: false });
  });

  test('a scoped route with a synchronous pipeline stays promise-free too', async () => {
    @Controller('/scoped-sync')
    class ScopedSync {
      readonly info = inject(RequestInfo);
      @Get('/')
      get(ctx: Ctx<'/'>) {
        return { id: this.info.id, scoped: ctx._scope !== undefined };
      }
    }
    @Module({ providers: [RequestInfo], controllers: [ScopedSync] })
    class ScopedSyncApp {}
    const scopedApp = await Bunavel.create(ScopedSyncApp);
    const out = call(scopedApp, '/scoped-sync');

    expect(out).toBeInstanceOf(Response);
    expect(await (out as Response).json()).toEqual({ id: 'none', scoped: true });
  });
});

describe('REQUEST token', () => {
  test('a plain class injecting REQUEST becomes request-scoped', async () => {
    class Tenant {
      readonly id = inject(REQUEST).headers.get('x-tenant');
    }
    @Controller('/tenant')
    class TenantController {
      readonly tenant = inject(Tenant);
      @Get('/')
      get() {
        return { id: this.tenant.id };
      }
    }
    @Module({ providers: [Tenant], controllers: [TenantController] })
    class M {}
    const app = await Bunavel.create(M);
    const [a, b] = await Promise.all([
      app.handle('/tenant', { headers: { 'x-tenant': 'acme' } }),
      app.handle('/tenant', { headers: { 'x-tenant': 'globex' } }),
    ]);

    expect(((await a.json()) as { id: string }).id).toBe('acme');
    expect(((await b.json()) as { id: string }).id).toBe('globex');
    expect(() => app.get(Tenant)).toThrow(
      /Tenant is request-scoped \(it injects InjectionToken\(REQUEST\)\)/,
    );
  });

  test('REQUEST is the same Context the handler receives', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class Holder {
      readonly ctx = inject(REQUEST);
    }
    @Controller('/ctx')
    class C {
      readonly holder = inject(Holder);
      @Get('/')
      get(ctx: Ctx<'/'>) {
        return { same: this.holder.ctx === ctx };
      }
    }
    @Module({ providers: [Holder], controllers: [C] })
    class M {}
    const app = await Bunavel.create(M);

    expect(await (await app.handle('/ctx')).json()).toEqual({ same: true });
  });
});

describe('Scope.TRANSIENT', () => {
  @Injectable({ scope: Scope.TRANSIENT })
  class Logger {
    static created = 0;
    readonly n = ++Logger.created;
    onModuleInit() {
      LoggerInit.count++;
    }
  }
  const LoggerInit = { count: 0 };

  class A {
    readonly logger = inject(Logger);
  }
  class B {
    readonly logger = inject(Logger);
    readonly second = inject(Logger);
  }

  test('a new instance per injection; app-lifetime ones get lifecycle hooks', async () => {
    @Module({ providers: [Logger, A, B] })
    class M {}
    const app = await Bunavel.create(M);
    const a = app.get(A);
    const b = app.get(B);
    const all = new Set([a.logger, b.logger, b.second]);

    expect(all.size).toBe(3);
    expect(app.get(A)).toBe(a); // A itself is still a singleton
    expect(app.get(Logger)).not.toBe(app.get(Logger));
    expect(LoggerInit.count).toBeGreaterThanOrEqual(3);
  });

  test('inside a request-scoped consumer: new per request; a transient needing a request bubbles', async () => {
    @Injectable({ scope: Scope.TRANSIENT })
    class RequestLogger implements OnRequestDestroy {
      static destroyed = 0;
      readonly id = inject(REQUEST).headers.get('x-id');
      onRequestDestroy() {
        RequestLogger.destroyed++;
      }
    }
    class Service {
      readonly logger = inject(RequestLogger);
      readonly plain = inject(Logger);
    }
    @Controller('/t')
    class C {
      readonly service = inject(Service);
      readonly logger = inject(RequestLogger);
      @Get('/')
      get() {
        return {
          ids: [this.service.logger.id, this.logger.id],
          distinct: this.service.logger !== this.logger,
          plainN: this.service.plain.n,
        };
      }
    }
    @Module({ providers: [Logger, RequestLogger, Service], controllers: [C] })
    class M {}
    const app = await Bunavel.create(M);
    const one = (await (await app.handle('/t', { headers: { 'x-id': '1' } })).json()) as {
      ids: string[];
      distinct: boolean;
      plainN: number;
    };
    const two = (await (await app.handle('/t', { headers: { 'x-id': '2' } })).json()) as {
      plainN: number;
    };

    expect(one).toMatchObject({ ids: ['1', '1'], distinct: true });
    expect(two.plainN).not.toBe(one.plainN);
    expect(RequestLogger.destroyed).toBe(4);
    expect(() => app.get(Service)).toThrow(RequestScopeRequiredError);
  });
});

describe('lifecycle', () => {
  test('request instances get no app lifecycle hooks; onRequestDestroy runs dependents first, async ok, errors isolated', async () => {
    const log: string[] = [];

    @Injectable({ scope: Scope.REQUEST })
    class Db implements OnRequestDestroy {
      onModuleInit() {
        log.push('db:init');
      }
      onModuleDestroy() {
        log.push('db:moduleDestroy');
      }
      async onRequestDestroy() {
        await sleep(1);
        log.push('db:destroy');
      }
    }
    @Injectable({ scope: Scope.REQUEST })
    class Repo implements OnRequestDestroy {
      readonly db = inject(Db);
      onRequestDestroy() {
        log.push('repo:destroy');
        throw new Error('cleanup failed');
      }
    }
    @Controller('/l')
    class C {
      readonly repo = inject(Repo);
      @Get('/')
      get() {
        log.push('handler');

        return 'ok';
      }
    }
    @Module({ providers: [Db, Repo], controllers: [C] })
    class M {}
    const error = spyOn(console, 'error').mockImplementation(() => {});

    try {
      const app = await Bunavel.create(M);
      const res = await app.handle('/l');

      expect(await res.text()).toBe('ok');
      await sleep(5);
      expect(log).toEqual(['handler', 'repo:destroy', 'db:destroy']);
      expect(error).toHaveBeenCalledTimes(1);
      expect(String(error.mock.calls[0]![0])).toContain('onRequestDestroy failed in Repo');
      await app.close();
      expect(log).not.toContain('db:moduleDestroy');
    } finally {
      error.mockRestore();
    }
  });

  test('module classes and mounts must stay singletons', async () => {
    @Module({ providers: [RequestInfo] })
    class Bad {
      readonly info = inject(RequestInfo);
    }
    await expect(Bunavel.create(Bad)).rejects.toThrow(/Module Bad can't be request-scoped/);

    @Mount()
    class ScopedMount implements Mountable {
      readonly info = inject(RequestInfo);
      readonly path = '/mounted';
      fetch() {
        return new Response('never');
      }
    }
    @Module({ providers: [RequestInfo, ScopedMount] })
    class WithMount {}
    const app = await Bunavel.create(WithMount);

    await expect(app.handle('/mounted')).rejects.toThrow(
      /Mount ScopedMount can't be request-scoped \(it injects RequestInfo\)/,
    );
  });

  test('circular request-scoped dependencies are reported', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class X {
      readonly y: unknown = inject(Y);
    }
    @Injectable({ scope: Scope.REQUEST })
    class Y {
      readonly x: unknown = inject(X);
    }
    @Controller('/c')
    class C {
      readonly x = inject(X);
      @Get('/')
      get() {
        return 'never';
      }
    }
    @Module({ providers: [X, Y], controllers: [C] })
    class M {}
    const app = await Bunavel.create(M);

    app.onUnhandledError = () => {};

    const res = await app.handle('/c');

    expect(res.status).toBe(500);
    expect(() => app.resolve(X, new RequestScope())).toThrow(
      /Circular dependency detected: .*X → Y → X/,
    );
  });
});

describe('factory and alias providers', () => {
  const TENANT = new InjectionToken<{ id: string | null }>('TENANT');
  const ALIAS = new InjectionToken<{ id: string | null }>('ALIAS');

  test('request-scoped factories run per request with REQUEST injected; aliases follow', async () => {
    let calls = 0;

    @Controller('/f')
    class C {
      readonly tenant = inject(TENANT);
      readonly alias = inject(ALIAS);
      @Get('/')
      get() {
        return { id: this.tenant.id, same: this.alias === this.tenant };
      }
    }
    @Module({
      providers: [
        {
          provide: TENANT,
          scope: Scope.REQUEST,
          inject: [REQUEST],
          useFactory: (req: Context) => (calls++, { id: req.headers.get('x-tenant') }),
        },
        { provide: ALIAS, useExisting: TENANT },
      ],
      controllers: [C],
    })
    class M {}
    const app = await Bunavel.create(M);

    expect(await (await app.handle('/f', { headers: { 'x-tenant': 'one' } })).json()).toEqual({
      id: 'one',
      same: true,
    });
    expect(await (await app.handle('/f', { headers: { 'x-tenant': 'two' } })).json()).toEqual({
      id: 'two',
      same: true,
    });
    expect(calls).toBe(2);
  });

  test('a factory singleton that injects REQUEST bubbles too', async () => {
    @Controller('/f2')
    class C {
      readonly tenant = inject(TENANT);
      @Get('/')
      get() {
        return this.tenant;
      }
    }
    @Module({
      providers: [
        {
          provide: TENANT,
          inject: [REQUEST],
          useFactory: (req: Context) => ({ id: req.headers.get('x-tenant') }),
        },
      ],
      controllers: [C],
    })
    class M {}
    const app = await Bunavel.create(M);

    expect(await (await app.handle('/f2', { headers: { 'x-tenant': 'z' } })).json()).toEqual({
      id: 'z',
    });
  });

  test('an async request-scoped factory is an error at request time', async () => {
    @Controller('/f3')
    class C {
      readonly tenant = inject(TENANT);
      @Get('/')
      get() {
        return this.tenant;
      }
    }
    @Module({
      providers: [{ provide: TENANT, scope: Scope.REQUEST, useFactory: async () => ({ id: 'x' }) }],
      controllers: [C],
    })
    class M {}
    const app = await Bunavel.create(M);
    let error: unknown;

    app.onUnhandledError = (e) => (error = e);
    expect((await app.handle('/f3')).status).toBe(500);
    expect(String(error)).toContain('must be synchronous');
  });
});

describe('testing: overrideProvider', () => {
  class FakeInfo {
    static created = 0;
    readonly n = ++FakeInfo.created;
    readonly id = 'fake';
    readonly seen: string[] = [];
    onRequestDestroy() {}
  }

  test('useClass keeps the original request scope', async () => {
    const app = await Test.createTestingModule(ScopedModule)
      .overrideProvider(RequestInfo)
      .useClass(FakeInfo)
      .compile();
    const a = (await (await get(app, '/scoped', 'ignored')).json()) as {
      greeting: string;
      n: number;
    };
    const b = (await (await get(app, '/scoped', 'ignored')).json()) as { n: number };

    expect(a.greeting).toBe('hello fake');
    expect(b.n).toBe(a.n + 1);
  });

  test('useClass with its own @Injectable({ scope }) uses that scope', async () => {
    @Injectable({ scope: Scope.DEFAULT })
    class SingletonInfo extends FakeInfo {}
    const app = await Test.createTestingModule(ScopedModule)
      .overrideProvider(RequestInfo)
      .useClass(SingletonInfo)
      .compile();
    const a = (await (await get(app, '/scoped')).json()) as { n: number };
    const b = (await (await get(app, '/scoped')).json()) as { n: number };

    expect(b.n).toBe(a.n);
    // Greeter no longer depends on anything request-scoped, so it is a singleton again.
    expect(app.get(Greeter).greet()).toBe('hello fake');
  });

  test('useValue makes it a single value; useFactory runs per request', async () => {
    const value = { id: 'value', n: 7, seen: [] as string[] };
    const byValue = await Test.createTestingModule(ScopedModule)
      .overrideProvider(RequestInfo)
      .useValue(value as unknown as RequestInfo)
      .compile();

    expect(byValue.get(RequestInfo)).toBe(value as unknown as RequestInfo);
    expect(byValue.get(Greeter).greet()).toBe('hello value');

    let calls = 0;
    const byFactory = await Test.createTestingModule(ScopedModule)
      .overrideProvider(RequestInfo)
      .useFactory(() => ({ id: `f${++calls}`, n: calls, seen: [] }) as unknown as RequestInfo)
      .compile();

    expect(
      ((await (await get(byFactory, '/scoped')).json()) as { greeting: string }).greeting,
    ).toBe('hello f1');
    expect(
      ((await (await get(byFactory, '/scoped')).json()) as { greeting: string }).greeting,
    ).toBe('hello f2');
  });
});

describe('middleware', () => {
  test('path-targeted middleware decided per request on a request-scoped route', async () => {
    @Controller('/sel')
    class C {
      readonly info = inject(RequestInfo);
      @Get('/:name')
      get() {
        return { seen: this.info.seen };
      }
    }
    @Module({ providers: [RequestInfo], controllers: [C] })
    class M implements ConfiguresMiddleware {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(ScopedMiddleware).forRoutes('/sel/a');
      }
    }
    const app = await Bunavel.create(M);
    const a = await app.handle('/sel/a', { headers: { 'x-id': 'a' } });

    expect(a.headers.get('x-middleware-saw')).toBe('a');
    expect(await a.json()).toEqual({ seen: ['middleware'] });
    const b = await app.handle('/sel/b', { headers: { 'x-id': 'b' } });

    expect(b.headers.get('x-middleware-saw')).toBeNull();
    expect(await b.json()).toEqual({ seen: [] });
  });

  test('app.use() with a request-scoped middleware class works on routes and 404s', async () => {
    @Controller('/m')
    class C {
      @Get('/')
      get() {
        return 'ok';
      }
    }
    @Module({ providers: [RequestInfo], controllers: [C] })
    class M {}
    const app = await Bunavel.create(M);

    app.use(ScopedMiddleware);
    const ok = await app.handle('/m', { headers: { 'x-id': 'r' } });

    expect(ok.headers.get('x-middleware-saw')).toBe('r');
    const missing = await app.handle('/nope', { headers: { 'x-id': 'n' } });

    expect(missing.status).toBe(404);
    expect(missing.headers.get('x-middleware-saw')).toBe('n');
  });
});

// ---------------------------------------------------------------- websockets

@Injectable({ scope: Scope.REQUEST })
class Connection implements OnRequestDestroy {
  static destroyed: string[] = [];
  readonly user = new URL(inject(REQUEST).req.url).searchParams.get('user') ?? 'anon';
  messages = 0;
  checkedByGuard = false;
  onRequestDestroy() {
    Connection.destroyed.push(this.user);
  }
}

class ConnectionGuard implements CanActivate {
  private readonly connection = inject(Connection);
  canActivate() {
    this.connection.checkedByGuard = true;

    return this.connection.user !== 'banned';
  }
}

@WebSocketGateway('/scoped-ws')
@UseGuards(ConnectionGuard)
class ScopedGateway implements OnGatewayConnection, OnGatewayDisconnect {
  static instances = new Set<ScopedGateway>();
  readonly connection = inject(Connection);
  disconnected = false;
  handleConnection(client: WsClient) {
    ScopedGateway.instances.add(this);
    client.send('hello', { user: this.connection.user, guard: this.connection.checkedByGuard });
  }
  handleDisconnect() {
    this.disconnected = true;
  }
  @SubscribeMessage('count')
  count() {
    return { user: this.connection.user, messages: ++this.connection.messages };
  }
}

@Module({ providers: [Connection, ScopedGateway] })
class WsModule {}

describe('request-scoped WebSocket gateways (one scope per connection)', () => {
  let app: Application;
  let base: URL;

  beforeAll(async () => {
    app = await Bunavel.create(WsModule);
    base = (await listenLocal(app)).url;
  });
  afterAll(() => app.close());

  type Msg = { event: string; data: Record<string, unknown> };
  const connect = (user: string) =>
    new Promise<{ ws: WebSocket; next: () => Promise<Msg> }>((resolve, reject) => {
      const url = new URL(`/scoped-ws?user=${user}`, base);

      url.protocol = 'ws:';
      const ws = new WebSocket(url);
      const queue: Msg[] = [];
      const waiters: Array<(m: Msg) => void> = [];

      ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data)) as Msg;
        const w = waiters.shift();

        if (w) w(m);
        else queue.push(m);
      };

      const next = () =>
        new Promise<Msg>((r) => (queue.length ? r(queue.shift()!) : waiters.push(r)));

      ws.onopen = () => resolve({ ws, next });
      ws.onerror = () => reject(new Error('connection failed'));
    });

  test('each connection has its own instances, shared with the upgrade guard, kept across messages, destroyed on close', async () => {
    const a = await connect('ada');
    const b = await connect('bob');

    expect(await a.next()).toEqual({ event: 'hello', data: { user: 'ada', guard: true } });
    expect(await b.next()).toEqual({ event: 'hello', data: { user: 'bob', guard: true } });

    for (const _ of [1, 2]) a.ws.send(JSON.stringify({ event: 'count' }));

    b.ws.send(JSON.stringify({ event: 'count' }));
    expect(await a.next()).toEqual({ event: 'count', data: { user: 'ada', messages: 1 } });
    expect(await a.next()).toEqual({ event: 'count', data: { user: 'ada', messages: 2 } });
    expect(await b.next()).toEqual({ event: 'count', data: { user: 'bob', messages: 1 } });
    expect(ScopedGateway.instances.size).toBe(2);

    Connection.destroyed.length = 0;
    a.ws.close();

    for (let i = 0; i < 50 && Connection.destroyed.length === 0; i++) await sleep(5);

    expect(Connection.destroyed).toEqual(['ada']);
    expect(
      [...ScopedGateway.instances].find((g) => g.connection.user === 'ada')!.disconnected,
    ).toBe(true);
    b.ws.close();

    for (let i = 0; i < 50 && Connection.destroyed.length === 1; i++) await sleep(5);

    expect(Connection.destroyed).toEqual(['ada', 'bob']);
  });

  test('a request-scoped guard can refuse the upgrade; its scope still ends', async () => {
    Connection.destroyed.length = 0;
    await expect(connect('banned')).rejects.toThrow();
    expect(Connection.destroyed).toEqual(['banned']);
  });
});

// ------------------------------------------------------------- review fixes

describe('discovery of non-singleton providers', () => {
  test('@Interval on a provider that bubbled to request scope fails boot, naming the chain', async () => {
    class Jobs {
      readonly info = inject(RequestInfo);
      @Interval(10)
      tick() {}
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [RequestInfo, Jobs] })
    class M {}
    const app = await Bunavel.create(M);

    await expect(app.init()).rejects.toThrow(
      /Jobs\.tick is a scheduled job, but Jobs is request-scoped \(it injects RequestInfo\)/,
    );
    await app.close();
  });

  test('@Cron on a transient provider fails boot too', async () => {
    @Injectable({ scope: Scope.TRANSIENT })
    class Nightly {
      @Cron('0 0 * * *')
      run() {}
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Nightly] })
    class M {}
    const app = await Bunavel.create(M);

    await expect(app.init()).rejects.toThrow(/Nightly is transient/);
    await app.close();
  });

  test('a request-scoped @Policy fails boot', async () => {
    @Policy('doc')
    class DocPolicy {
      readonly info = inject(RequestInfo);
      view() {
        return true;
      }
    }
    @Module({
      imports: [AuthModule.forRoot({ authenticate: () => null })],
      providers: [RequestInfo, DocPolicy],
    })
    class M {}
    const app = await Bunavel.create(M);

    await expect(app.init()).rejects.toThrow(/Policy 'doc' \(DocPolicy\) is request-scoped/);
    await app.close();
  });
});

describe('request-scoped instances are checked on the instance, not the prototype', () => {
  test('middleware with an arrow-function use field', async () => {
    class ArrowMiddleware {
      readonly info = inject(RequestInfo);
      use = (_ctx: Context, next: Next) => {
        const res = next();
        const tag = (r: Response) => (r.headers.set('x-arrow', this.info.id), r);

        return res instanceof Promise ? res.then(tag) : tag(res);
      };
    }
    @Controller('/arrow')
    class C {
      @Get('/')
      get() {
        return 'ok';
      }
    }
    @Module({ providers: [RequestInfo], controllers: [C] })
    class M {}
    const app = await Bunavel.create(M);

    app.use(ArrowMiddleware);
    const res = await app.handle('/arrow', { headers: { 'x-id': 'arrow' } });

    expect(res.status).toBe(200);
    expect(res.headers.get('x-arrow')).toBe('arrow');
  });
});

describe('transient lifetimes', () => {
  test('transients fetched after boot are not tracked; boot-time ones are', async () => {
    let inits = 0;
    let destroys = 0;

    @Injectable({ scope: Scope.TRANSIENT })
    class T {
      onModuleInit() {
        inits++;
      }
      onModuleDestroy() {
        destroys++;
      }
    }
    class Owner {
      readonly t = inject(T);
    }
    @Module({ providers: [T, Owner] })
    class M {}
    const app = await Bunavel.create(M);

    await app.init();

    for (let i = 0; i < 1000; i++) app.get(T);

    await app.close();
    expect(inits).toBe(1); // Owner's
    expect(destroys).toBe(1);
  });

  test('a transient controller is built once, not once at boot and again for routes', async () => {
    let built = 0;

    @Injectable({ scope: Scope.TRANSIENT })
    @Controller('/tc')
    class C {
      constructor() {
        built++;
      }
      @Get('/')
      get() {
        return 'ok';
      }
    }
    @Module({ controllers: [C] })
    class M {}
    const app = await Bunavel.create(M);

    await app.handle('/tc');
    await app.handle('/tc');
    expect(built).toBe(1);
  });
});

describe('factories', () => {
  const TOKEN = new InjectionToken<string>('TOKEN');
  const MISSING = new InjectionToken<string>('MISSING');

  test('a request-scoped factory with a missing dependency fails boot', async () => {
    @Module({
      providers: [
        { provide: TOKEN, scope: Scope.REQUEST, inject: [MISSING], useFactory: (s: string) => s },
      ],
    })
    class M {}
    await expect(Bunavel.create(M)).rejects.toThrow(
      /Cannot resolve InjectionToken\(MISSING\) \(dependency of factory InjectionToken\(TOKEN\)\)/,
    );
  });

  test('inject() works inside a request-scoped factory body', async () => {
    @Module({
      providers: [
        RequestInfo,
        { provide: TOKEN, scope: Scope.REQUEST, useFactory: () => `id:${inject(RequestInfo).id}` },
      ],
    })
    class M {}
    const app = await Bunavel.create(M);
    const scope = new RequestScope({ headers: new Headers({ 'x-id': 'fx' }) });

    expect(app.resolve(TOKEN, scope)).toBe('id:fx');
  });
});

describe('per-connection gateways: build and lifetime', () => {
  @Injectable({ scope: Scope.TRANSIENT })
  @WebSocketGateway('/transient-ws', { origin: '*' })
  class TransientGateway {
    static built = 0;
    static connected = 0;
    readonly connection = inject(Connection);
    readonly n = ++TransientGateway.built;
    // Arrow-field hooks are found on the instance.
    handleConnection = (client: WsClient) => {
      TransientGateway.connected++;
      client.send('hello', { n: this.n });
    };
    @SubscribeMessage('who')
    who() {
      return { n: this.n };
    }
  }

  @Injectable({ scope: Scope.REQUEST })
  @WebSocketGateway('/broken-ws', { origin: '*' })
  class BrokenGateway {
    readonly connection = inject(Connection);
    constructor() {
      if (this.connection.user === 'broken') throw new Error('cannot build');
    }
  }

  @Module({ providers: [Connection, TransientGateway, BrokenGateway] })
  class M {}

  let app: Application;
  let base: URL;

  beforeAll(async () => {
    app = await Bunavel.create(M);
    base = (await listenLocal(app)).url;
  });
  afterAll(() => app.close());

  const open = (path: string) => {
    const url = new URL(path, base);

    url.protocol = 'ws:';

    return new WebSocket(url);
  };

  test('a transient gateway that bubbles is built once per connection, at open', async () => {
    const before = TransientGateway.built;
    const ws = open('/transient-ws?user=t');
    const messages: Array<{ event: string; data: { n: number } }> = [];

    ws.onmessage = (e) => messages.push(JSON.parse(String(e.data)));
    await new Promise((r) => (ws.onopen = r));
    ws.send(JSON.stringify({ event: 'who' }));
    ws.send(JSON.stringify({ event: 'who' }));

    for (let i = 0; i < 50 && messages.length < 3; i++) await sleep(5);

    expect(TransientGateway.built - before).toBe(1);
    expect(TransientGateway.connected).toBe(1);
    const n = messages[0]!.data.n;

    expect(messages.map((m) => m.data.n)).toEqual([n, n, n]);
    ws.close();
  });

  test('a gateway that fails to build closes the socket and ends its scope', async () => {
    Connection.destroyed.length = 0;
    const error = spyOn(console, 'error').mockImplementation(() => {});

    try {
      const ws = open('/broken-ws?user=broken');
      const code = await new Promise<number>((r) => (ws.onclose = (e) => r(e.code)));

      expect(code).toBe(1011);

      for (let i = 0; i < 50 && !Connection.destroyed.includes('broken'); i++) await sleep(5);

      expect(Connection.destroyed).toContain('broken');
    } finally {
      error.mockRestore();
    }
  });
});

const DocFiles = { doc: UploadedFile() };

describe('scoped routes with uploads, body limits and SSE', () => {
  @Controller('/scoped-io')
  class IoController {
    readonly info = inject(RequestInfo);

    @Post('/upload', { files: DocFiles, maxBodySize: 2000 })
    upload(ctx: Ctx<'/upload', { files: typeof DocFiles }>) {
      return { id: this.info.id, name: ctx.files.doc.name, size: ctx.files.doc.size };
    }

    @Sse('/events')
    async *events() {
      yield { data: this.info.id };
      await sleep(5);
      // Still alive while the stream runs: the scope ends with the stream.
      yield { data: `${this.info.id}:${RequestInfo.destroyed.includes(this.info.id)}` };
    }
  }
  @Module({ providers: [RequestInfo], controllers: [IoController] })
  class M {}

  test('files and maxBodySize work on a request-scoped controller', async () => {
    const app = await Bunavel.create(M);
    const form = new FormData();

    form.set('doc', new File(['hello'], 'a.txt', { type: 'text/plain' }));
    const ok = await app.handle('/scoped-io/upload', {
      method: 'POST',
      body: form,
      headers: { 'x-id': 'up' },
    });

    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ id: 'up', name: 'a.txt', size: 5 });

    const big = new FormData();

    big.set('doc', new File(['x'.repeat(5000)], 'big.txt'));
    const tooBig = await app.handle('/scoped-io/upload', { method: 'POST', body: big });

    expect(tooBig.status).toBe(413);
  });

  test('@Sse on a request-scoped controller keeps its scope until the stream ends', async () => {
    const app = await Bunavel.create(M);

    RequestInfo.destroyed.length = 0;
    const res = await app.handle('/scoped-io/events', { headers: { 'x-id': 'ev' } });

    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const text = await res.text();

    expect(text).toContain('data: ev\n');
    expect(text).toContain('data: ev:false\n');
    expect(RequestInfo.destroyed).toEqual(['ev']);

    const head = await app.handle('/scoped-io/events', {
      method: 'HEAD',
      headers: { 'x-id': 'head' },
    });

    expect(head.status).toBe(200);
    // HEAD never runs the handler, so the controller (and RequestInfo) isn't even built.
    expect(RequestInfo.destroyed).toEqual(['ev']);
  });
});

describe('scoped @Sse(): the scope ends exactly once, whatever happens to the stream', () => {
  const ended: string[] = [];

  @Injectable({ scope: Scope.REQUEST })
  class StreamInfo implements OnRequestDestroy {
    readonly id = new URL(inject(REQUEST).req.url).searchParams.get('id') ?? 'none';
    onRequestDestroy() {
      ended.push(this.id);
    }
  }
  class SlowGuard implements CanActivate {
    readonly info = inject(StreamInfo);
    async canActivate() {
      await sleep(100);

      return true;
    }
  }
  @Controller('/once')
  class OnceController {
    readonly info = inject(StreamInfo);
    @Sse('/ok')
    async *ok() {
      yield { data: 1 };
      await sleep(5);
      yield { data: 2 };
    }
    @Sse('/forever')
    async *forever() {
      for (;;) {
        yield { data: this.info.id };
        await sleep(10);
      }
    }
    @Sse('/slow')
    @UseGuards(SlowGuard)
    async *slow() {
      for (;;) {
        yield { data: 1 };
        await sleep(10);
      }
    }
    @Sse('/throw')
    thrower(): AsyncIterable<unknown> {
      throw new Error('before the stream');
    }
    @Sse('/replaced')
    async *replaced() {
      yield { data: 'never sent' };
    }
  }
  @Module({ providers: [StreamInfo], controllers: [OnceController] })
  class M implements ConfiguresMiddleware {
    configure(consumer: MiddlewareConsumer) {
      // Throws away the SSE response after next(): the stream never runs.
      consumer
        .apply(async (_ctx: Context, next: Next) => {
          await next();

          return new Response('replaced');
        })
        .forRoutes('/once/replaced');
    }
  }

  let app: Application;
  let port: number;

  beforeAll(async () => {
    app = await Bunavel.create(M);

    app.onUnhandledError = () => {};

    port = (await listenLocal(app)).port!;
  });
  afterAll(() => app.close());

  /** Send a request on a raw socket and drop the connection after `ms`. */
  const dropAfter = (path: string, ms: number) =>
    new Promise<void>((resolve) => {
      const socket = tcpConnect(port, LOOPBACK, () => {
        socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\n\r\n`);
        setTimeout(() => {
          socket.destroy();
          resolve();
        }, ms);
      });
    });

  const settle = async (id: string, ms = 1000) => {
    for (let i = 0; i < ms / 10 && !ended.includes(id); i++) await sleep(10);

    await sleep(30); // a second end() would land here
  };

  const url = (path: string) => `http://${LOOPBACK}:${port}${path}`;

  test('a stream read to the end', async () => {
    ended.length = 0;
    expect(await (await fetch(url('/once/ok?id=ok'))).text()).toContain('data: 2');
    await settle('ok');
    expect(ended).toEqual(['ok']);
  });

  test('a client that leaves mid-stream', async () => {
    ended.length = 0;
    await dropAfter('/once/forever?id=mid', 50);
    await settle('mid');
    expect(ended).toEqual(['mid']);
  });

  test('a client that leaves during an async guard (before the stream exists)', async () => {
    ended.length = 0;
    await dropAfter('/once/slow?id=early', 20);
    await settle('early');
    expect(ended).toEqual(['early']);
  });

  test('a handler that throws before streaming', async () => {
    ended.length = 0;
    expect((await fetch(url('/once/throw?id=throw'))).status).toBe(500);
    await settle('throw');
    expect(ended).toEqual(['throw']);
  });

  test('middleware that replaces the SSE response after next()', async () => {
    ended.length = 0;
    expect(await (await fetch(url('/once/replaced?id=replaced'))).text()).toBe('replaced');
    await settle('replaced');
    expect(ended).toEqual(['replaced']);
  });
});

describe('throttling alongside request scope', () => {
  @Controller('/limited')
  class LimitedController {
    readonly info = inject(RequestInfo);
    @Get('/')
    get() {
      return this.info.id;
    }
  }

  test('a global ThrottlerGuard limits a request-scoped controller; every scope still ends', async () => {
    @Module({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 2 }])],
      providers: [RequestInfo],
      controllers: [LimitedController],
    })
    class M {}
    const app = await Bunavel.create(M);

    app.useGlobalGuards(ThrottlerGuard);
    RequestInfo.destroyed.length = 0;
    const statuses = [];

    for (const id of ['t1', 't2', 't3']) {
      statuses.push((await app.handle('/limited', { headers: { 'x-id': id } })).status);
    }

    expect(statuses).toEqual([200, 200, 429]);
    // The rejected request never reached the handler, so its controller wasn't built.
    expect(RequestInfo.destroyed).toEqual(['t1', 't2']);
  });

  test('a request-scoped ThrottlerGuard subclass counts per request-scoped tracker', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class TenantThrottler extends ThrottlerGuard {
      private readonly info = inject(RequestInfo);
      protected override getTracker() {
        return `tenant:${this.info.id}`;
      }
    }
    @Module({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1 }])],
      providers: [RequestInfo],
      controllers: [LimitedController],
    })
    class M {}
    const app = await Bunavel.create(M);

    app.useGlobalGuards(TenantThrottler);
    const hit = async (id: string) =>
      (await app.handle('/limited', { headers: { 'x-id': id } })).status;

    expect(await hit('a')).toBe(200);
    expect(await hit('b')).toBe(200); // another tenant, another bucket
    expect(await hit('a')).toBe(429);
  });
});
