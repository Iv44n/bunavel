import { describe, expect, spyOn, test } from 'bun:test';
import {
  Bunavel,
  Catch,
  Controller,
  Get,
  HttpException,
  Injectable,
  InjectionToken,
  Module,
  ModuleRef,
  Post,
  REQUEST,
  RequestScope,
  Scope,
  Test as RootTest,
  UseFilters,
  UseGuards,
  UseInterceptors,
  inject,
  type CanActivate,
  type Context,
  type Ctx,
  type DynamicModule,
  type ExceptionFilter,
  type Interceptor,
  type Token,
} from 'bunavel';
import { Test, TestingModule, request } from 'bunavel/testing';

// ---------------------------------------------------------------------------------------
// An app with a deep import chain, a global module, decorator enhancers and inject() fields.

const GREETING = new InjectionToken<string>('GREETING');

class Clock {
  now() {
    return 'real-time';
  }
}

@Module({ providers: [Clock], exports: [Clock], global: true })
class ClockModule {}

class Repo {
  find(id: string) {
    return { id, source: 'db' };
  }
}

@Module({ providers: [Repo], exports: [Repo] })
class DataModule {}

@Module({ imports: [DataModule], exports: [DataModule] })
class InfraModule {}

class Users {
  // inject() field initializers: both resolve through overrides.
  private readonly repo = inject(Repo);
  private readonly clock = inject(Clock);
  find(id: string) {
    return { ...this.repo.find(id), at: this.clock.now() };
  }
}

class AuthGuard implements CanActivate {
  canActivate(ctx: Context) {
    return ctx.req.headers.get('authorization') === 'secret';
  }
}

class StampInterceptor implements Interceptor {
  async intercept(_ctx: Context, next: () => Promise<unknown>) {
    return { stamped: 'real', data: await next() };
  }
}

class Boom extends Error {}

@Catch(Boom)
class BoomFilter implements ExceptionFilter<Boom> {
  catch() {
    return Response.json({ filter: 'real' }, { status: 418 });
  }
}

@Controller('/users')
@UseGuards(AuthGuard)
class UsersController {
  private readonly users = inject(Users);

  @Get('/:id')
  @UseInterceptors(StampInterceptor)
  one(ctx: Ctx<'/:id'>) {
    return this.users.find(ctx.params.id);
  }

  @Get('/boom/now')
  @UseFilters(BoomFilter)
  boom(): never {
    throw new Boom();
  }

  @Post('/')
  async create(ctx: Ctx<'/'>) {
    ctx.status(201);

    return { created: await ctx.readBody(), q: ctx.query.tag ?? null };
  }
}

@Module({
  imports: [ClockModule, InfraModule],
  providers: [Users, { provide: GREETING, useValue: 'hello' }],
  controllers: [UsersController],
})
class AppModule {}

const authed = { authorization: 'secret' };

describe('Test.createTestingModule', () => {
  test('compiles a module class; the result is the app (get, handle)', async () => {
    const app = await Test.createTestingModule(AppModule).compile();

    expect(app).toBeInstanceOf(TestingModule);
    expect(app.get(Users).find('1')).toEqual({ id: '1', source: 'db', at: 'real-time' });
    const res = await app.handle(new Request('http://localhost/users/1', { headers: authed }));

    expect(await res.json()).toEqual({
      stamped: 'real',
      data: { id: '1', source: 'db', at: 'real-time' },
    });
    expect(app.createNestApplication()).toBe(app);
    await app.close();
  });

  test('accepts module metadata: { imports, providers, controllers }', async () => {
    const app = await Test.createTestingModule({
      imports: [InfraModule],
      providers: [Users, Clock],
    }).compile();

    expect(app.get(Users).find('2').source).toBe('db');
    await app.close();
  });

  test('the root `bunavel` export is the same Test (backwards compatible)', () => {
    expect(RootTest).toBe(Test);
  });
});

describe('overrideProvider', () => {
  test('useValue reaches a deep import and inject() field initializers', async () => {
    const app = await Test.createTestingModule(AppModule)
      .overrideProvider(Repo)
      .useValue({ find: (id: string) => ({ id, source: 'fake' }) })
      .compile();

    expect(app.get(Users).find('3')).toEqual({ id: '3', source: 'fake', at: 'real-time' });
    expect(app.get(Repo).find('x').source).toBe('fake');
  });

  test('useClass replaces a provider of a global module', async () => {
    class FrozenClock extends Clock {
      override now() {
        return 'frozen';
      }
    }
    const app = await Test.createTestingModule(AppModule)
      .overrideProvider(Clock)
      .useClass(FrozenClock)
      .compile();

    expect(app.get(Clock)).toBeInstanceOf(FrozenClock);
    expect(app.get(Users).find('4').at).toBe('frozen');
  });

  test('useFactory({ factory, inject }) gets typed dependencies, async allowed', async () => {
    const app = await Test.createTestingModule(AppModule)
      .overrideProvider(GREETING)
      .useFactory({
        inject: [Clock, Repo],
        factory: async (clock, repo) => `${clock.now()}/${repo.find('z').source}`,
      })
      .compile();

    expect(app.get(GREETING)).toBe('real-time/db');
  });

  test('useFactory(fn) shorthand still works', async () => {
    const app = await Test.createTestingModule(AppModule)
      .overrideProvider(GREETING)
      .useFactory(() => 'from factory')
      .compile();

    expect(app.get(GREETING)).toBe('from factory');
  });

  test('a factory cannot replace a class that is only instantiated on its own', async () => {
    const app = await Test.createTestingModule(AppModule)
      .overrideProvider(AuthGuard)
      .useFactory(() => ({ canActivate: () => true }))
      .compile();

    await expect(app.init()).rejects.toThrow('Use useValue() or useClass()');
  });
});

describe('overrideGuard / overrideInterceptor / overrideFilter', () => {
  test('overrideGuard replaces a @UseGuards() class', async () => {
    const app = await Test.createTestingModule(AppModule)
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    await request(app).get('/users/5').expect(200);
  });

  test('overrideGuard replaces a global guard class and a guard registered as a provider', async () => {
    let checks = 0;

    class AllowAll implements CanActivate {
      canActivate() {
        checks++;

        return true;
      }
    }
    @Controller('/open')
    class OpenController {
      @Get('/')
      get() {
        return 'ok';
      }
    }
    @Module({ providers: [AuthGuard], controllers: [OpenController] })
    class M {}
    const app = await Test.createTestingModule(M)
      .overrideGuard(AuthGuard)
      .useClass(AllowAll)
      .compile();

    app.useGlobalGuards(AuthGuard);
    await request(app).get('/open').expect(200, 'ok');
    expect(checks).toBe(1);
    expect(app.get(AuthGuard)).toBeInstanceOf(AllowAll);
  });

  test('overrideInterceptor and overrideFilter', async () => {
    class FakeStamp implements Interceptor {
      async intercept(_ctx: Context, next: () => Promise<unknown>) {
        return { stamped: 'fake', data: await next() };
      }
    }
    const app = await Test.createTestingModule(AppModule)
      .overrideInterceptor(StampInterceptor)
      .useClass(FakeStamp)
      .overrideFilter(BoomFilter)
      .useValue({ catch: () => Response.json({ filter: 'fake' }, { status: 409 }) })
      .compile();
    const body = await request(app).get('/users/6').set(authed).expect(200).json<{
      stamped: string;
    }>();

    expect(body.stamped).toBe('fake');
    await request(app).get('/users/boom/now').set(authed).expect(409, { filter: 'fake' });
  });
});

describe('overrideModule', () => {
  test('useModule swaps a module imported deep in the graph (and its re-export)', async () => {
    class MemoryRepo {
      find(id: string) {
        return { id, source: 'memory' };
      }
    }
    @Module({ providers: [{ provide: Repo, useClass: MemoryRepo }], exports: [Repo] })
    class MemoryDataModule {}
    const app = await Test.createTestingModule(AppModule)
      .overrideModule(DataModule)
      .useModule(MemoryDataModule)
      .compile();

    expect(app.get(Users).find('7').source).toBe('memory');
  });

  test('a dynamic module is matched by reference', async () => {
    const LABEL = new InjectionToken<string>('LABEL');

    @Module({})
    class LabelModule {
      static forRoot(label: string): DynamicModule {
        return {
          module: LabelModule,
          providers: [{ provide: LABEL, useValue: label }],
          exports: [LABEL],
        };
      }
    }
    const registered = LabelModule.forRoot('prod');

    @Module({ imports: [registered], exports: [LabelModule] })
    class Feature {}
    @Module({ imports: [Feature] })
    class Root {}

    const swapped = await Test.createTestingModule(Root)
      .overrideModule(registered)
      .useModule(LabelModule.forRoot('test'))
      .compile();

    expect(swapped.get(LABEL)).toBe('test');

    // A new forRoot() object is a different module: compile() says so instead of ignoring it.
    await expect(
      Test.createTestingModule(Root)
        .overrideModule(LabelModule.forRoot('prod'))
        .useModule(LabelModule.forRoot('test'))
        .compile(),
    ).rejects.toThrow('each LabelModule.forRoot() call creates a new module');
    // The class, when the app imports a dynamic module of it.
    await expect(
      Test.createTestingModule(Root)
        .overrideModule(LabelModule)
        .useModule(LabelModule.forRoot('test'))
        .compile(),
    ).rejects.toThrow(
      'The app imports a dynamic module of LabelModule (like LabelModule.forRoot())',
    );

    // Swapped for another module class: Feature's `exports: [LabelModule]` follows the swap.
    @Module({ providers: [{ provide: LABEL, useValue: 'other' }], exports: [LABEL] })
    class OtherLabelModule {}
    const other = await Test.createTestingModule(Root)
      .overrideModule(registered)
      .useModule(OtherLabelModule)
      .compile();

    expect(other.get(LABEL)).toBe('other');
  });
});

describe('useMocker', () => {
  class Mailer {
    send(_to: string): string {
      throw new Error('real mailer');
    }
  }
  const API_KEY = new InjectionToken<string>('API_KEY');

  class Signup {
    readonly mailer = inject(Mailer);
    readonly key = inject(API_KEY);
    readonly optional = inject(new InjectionToken<string>('OPTIONAL'), { optional: true });
    run() {
      return this.mailer.send('ada@example.com');
    }
  }

  test('mocks every dependency no module provides, once per token', async () => {
    const asked: Token[] = [];
    const app = await Test.createTestingModule({ providers: [Signup] })
      .useMocker((token) => {
        asked.push(token);

        if (token === Mailer) return { send: (to: string) => `mocked ${to}` };

        if (token === API_KEY) return 'k_test';
      })
      .compile();
    const signup = app.get(Signup);

    expect(signup.run()).toBe('mocked ada@example.com');
    expect(signup.key).toBe('k_test');
    expect(signup.optional).toBeUndefined(); // optional injections are not mocked
    expect(app.get(Mailer)).toBe(signup.mailer);
    expect(asked).toEqual([Mailer, API_KEY]);
  });

  test('factory dependencies are mocked too; undefined leaves a token unresolved', async () => {
    const OUT = new InjectionToken<string>('OUT');
    const app = await Test.createTestingModule({
      providers: [{ provide: OUT, inject: [API_KEY], useFactory: (k: string) => `key=${k}` }],
    })
      .useMocker((token) => (token === API_KEY ? 'mock' : undefined))
      .compile();

    expect(app.get(OUT)).toBe('key=mock');

    const failing = Test.createTestingModule({ providers: [Signup] })
      .useMocker(() => undefined)
      .compile();

    await expect(failing).rejects.toThrow('Cannot resolve Mailer');
  });
});

describe('resolve() for scoped providers', () => {
  let destroyed = 0;

  @Injectable({ scope: Scope.REQUEST })
  class RequestInfo {
    readonly id = Math.random();
    readonly tenant = (inject(REQUEST) as Context | undefined)?.req.headers.get('x-tenant');
    onRequestDestroy() {
      destroyed++;
    }
  }
  class UsesInfo {
    readonly info = inject(RequestInfo);
  }
  @Injectable({ scope: Scope.TRANSIENT })
  class Temp {}

  @Module({ providers: [RequestInfo, UsesInfo, Temp] })
  class M {}

  test('a fresh scope per call; a passed scope shares instances; close() ends them', async () => {
    destroyed = 0;
    const app = await Test.createTestingModule(M).compile();
    const a = app.resolve(RequestInfo);
    const b = app.resolve(RequestInfo);

    expect(a).not.toBe(b);
    expect(app.resolve(Temp)).not.toBe(app.resolve(Temp));

    const scope = new RequestScope({
      req: new Request('http://x', { headers: { 'x-tenant': 't1' } }),
    });
    const shared = app.resolve(UsesInfo, scope);

    expect(app.resolve(RequestInfo, scope)).toBe(shared.info);
    expect(shared.info.tenant).toBe('t1');
    await scope.end();
    expect(destroyed).toBe(1);

    await app.close();
    expect(destroyed).toBe(3); // the two scopes resolve() created
  });

  test('a request-scoped override is resolved per scope', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class FakeInfo {
      readonly id = 'fake';
    }
    const app = await Test.createTestingModule(M)
      .overrideProvider(RequestInfo)
      .useClass(FakeInfo as unknown as typeof RequestInfo)
      .compile();

    expect(app.resolve(UsesInfo).info).toBeInstanceOf(FakeInfo);
    expect(() => app.get(UsesInfo)).toThrow('request-scoped');
  });
});

describe('request()', () => {
  test('headers, query, JSON body, status/body/header/function expectations', async () => {
    const app = await Test.createTestingModule(AppModule)
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate: (ctx) => ctx.req.headers.get('authorization') === 'secret',
      })
      .compile();
    const res = await request(app)
      .post('/users')
      .set('authorization', 'secret')
      .query({ tag: 'new' })
      .send({ name: 'Ada' })
      .expect(201, { created: { name: 'Ada' }, q: 'new' })
      .expect('content-type', /json/)
      .expect((r) => expect(r.ok).toBe(true));

    expect(res.body).toEqual({ created: { name: 'Ada' }, q: 'new' });
    expect(res.text).toBe(JSON.stringify(res.body));

    await request(app).get('/users/1').expect(403);
    expect(await request(app).get('/nope').text()).toContain('Not Found');
  });

  test('a failed expectation names the request and what came back', async () => {
    const app = await Test.createTestingModule(AppModule).compile();
    const error = await request(app)
      .get('/users/1?x=1')
      .expect(200)
      .then(
        () => undefined,
        (e: unknown) => e as Error,
      );

    expect(error?.message).toContain('GET /users/1?x=1: expected status 200, got 403');
    expect(error?.stack).toContain('testing.test.ts');

    const header = await request(app)
      .get('/users/1')
      .set(authed)
      .expect('x-missing', 'v')
      .then(
        () => undefined,
        (e: unknown) => (e as Error).message,
      );

    expect(header).toContain('expected header x-missing "v", got null');
  });

  test('works with an app from Bunavel.create() too', async () => {
    const app = await Bunavel.create(AppModule);

    await request(app).get('/users/1').expect(403);
  });
});

describe('lifecycle and isolation', () => {
  test('hooks run as in a real app: compile → onModuleInit, init → bootstrap, close → shutdown', async () => {
    const log: string[] = [];

    class Resource {
      onModuleInit() {
        log.push('init');
      }
      onApplicationBootstrap() {
        log.push('bootstrap');
      }
      onModuleDestroy() {
        log.push('destroy');
      }
      beforeApplicationShutdown(signal?: string) {
        log.push(`before:${signal}`);
      }
      onApplicationShutdown() {
        log.push('shutdown');
      }
    }
    @Module({ providers: [Resource] })
    class M {}
    const app = await Test.createTestingModule(M).compile();

    expect(log).toEqual(['init']);
    await app.init();
    expect(log).toEqual(['init', 'bootstrap']);
    await Promise.all([app.close('TEST'), app.close('TEST')]);
    expect(log).toEqual(['init', 'bootstrap', 'destroy', 'before:TEST', 'shutdown']);
  });

  test('await using closes the module at the end of the block', async () => {
    let closed = false;

    class Res {
      onApplicationShutdown() {
        closed = true;
      }
    }

    {
      await using app = await Test.createTestingModule({ providers: [Res] }).compile();
      expect(app.get(Res)).toBeInstanceOf(Res);
    }

    expect(closed).toBe(true);
  });

  test('testing modules are isolated from each other and from the builder', async () => {
    const builder = Test.createTestingModule(AppModule);
    const real = await builder.compile();
    const fake = await builder
      .overrideProvider(Repo)
      .useValue({ find: (id: string) => ({ id, source: 'fake' }) })
      .compile();
    const again = await Test.createTestingModule(AppModule).compile();

    expect(real.get(Users).find('1').source).toBe('db');
    expect(fake.get(Users).find('1').source).toBe('fake');
    expect(again.get(Users)).not.toBe(real.get(Users));
    expect(again.get(Clock)).not.toBe(real.get(Clock));
    await Promise.all([real.close(), fake.close(), again.close()]);
  });

  test('usable by helpers that only need get() (e.g. testing a job handler)', async () => {
    const helper = <T>(app: { get<U>(token: Token<U>): U }, token: Token<T>) => app.get(token);
    const app = await Test.createTestingModule(AppModule)
      .overrideProvider(Repo)
      .useValue({ find: (id: string) => ({ id, source: 'fake' }) })
      .compile();

    expect(helper(app, Users).find('1').source).toBe('fake');
  });

  test('errors in route handlers map like the real app', async () => {
    @Controller('/e')
    class E {
      @Get('/')
      fail(): never {
        throw new HttpException(422, 'nope');
      }
    }
    const app = await Test.createTestingModule({ controllers: [E] }).compile();

    await request(app).get('/e').expect(422);
  });
});

describe('typing', () => {
  test('override values and classes are checked against the token', () => {
    const builder = Test.createTestingModule(AppModule);

    builder.overrideProvider(GREETING).useValue('ok');
    // @ts-expect-error a number is not a string
    builder.overrideProvider(GREETING).useValue(1);
    // @ts-expect-error missing find()
    builder.overrideProvider(Repo).useValue({ nope: true });
    // @ts-expect-error Clock is not a Repo
    builder.overrideProvider(Repo).useClass(Clock);
    builder.overrideProvider(GREETING).useFactory({
      inject: [Clock],
      factory: (clock) => clock.now(),
    });
    // One line, so the directive holds whichever line a compiler reports the error on.
    const returnsClock = { inject: [Clock] as const, factory: (clock: Clock) => clock };

    // @ts-expect-error the factory must return a string
    builder.overrideProvider(GREETING).useFactory(returnsClock);
    builder.overrideProvider(GREETING).useFactory({
      inject: [Repo],
      // @ts-expect-error the injected Repo has no now()
      factory: (repo) => repo.now(),
    });
    // @ts-expect-error Clock has no canActivate()
    builder.overrideGuard(Clock);
    // @ts-expect-error the value must be a guard
    builder.overrideGuard(AuthGuard).useValue({ intercept: () => 1 });
    // @ts-expect-error an interceptor class is not a filter
    builder.overrideFilter(StampInterceptor);
    // @ts-expect-error a provider class is not a module import
    builder.overrideModule(DataModule).useModule('DataModule');
  });
});

describe('review fixes', () => {
  test('an override of one dynamic module leaves sibling registrations of its class exportable', async () => {
    const ROOT_OPT = new InjectionToken<string>('ROOT_OPT');
    const FEATURE = new InjectionToken<string>('FEATURE');

    @Module({})
    class Cfg {
      static forRoot(): DynamicModule {
        return {
          module: Cfg,
          providers: [{ provide: ROOT_OPT, useValue: 'real' }],
          exports: [ROOT_OPT],
        };
      }
      static forFeature(): DynamicModule {
        return {
          module: Cfg,
          providers: [{ provide: FEATURE, useValue: 'feature' }],
          exports: [FEATURE],
        };
      }
    }
    @Module({ providers: [{ provide: ROOT_OPT, useValue: 'fake' }], exports: [ROOT_OPT] })
    class FakeCfg {}
    const root = Cfg.forRoot();

    @Module({ imports: [Cfg.forFeature()], exports: [Cfg] })
    class Feature {}
    @Module({ imports: [root, Feature], exports: [Cfg] })
    class App {}
    const app = await Test.createTestingModule(App)
      .overrideModule(root)
      .useModule(FakeCfg)
      .compile();

    expect(app.get(ROOT_OPT)).toBe('fake');
    expect(app.get(FEATURE)).toBe('feature');

    // Two instances of one class in two modules, only one swapped.
    const A = new InjectionToken<string>('A');
    const B = new InjectionToken<string>('B');

    @Module({})
    class Feat {
      static of(t: InjectionToken<string>, v: string): DynamicModule {
        return { module: Feat, providers: [{ provide: t, useValue: v }], exports: [t] };
      }
    }
    @Module({ providers: [{ provide: A, useValue: 'fakeA' }], exports: [A] })
    class FakeA {}
    const fa = Feat.of(A, 'a');

    @Module({ imports: [fa], exports: [Feat] })
    class X {}
    @Module({ imports: [Feat.of(B, 'b')], exports: [Feat] })
    class Y {}
    @Module({ imports: [X, Y] })
    class R {}
    const two = await Test.createTestingModule(R).overrideModule(fa).useModule(FakeA).compile();

    expect([two.get(A), two.get(B)]).toEqual(['fakeA', 'b']);
  });

  test('a sent request refuses expect(), set(), send() and query()', async () => {
    const app = await Test.createTestingModule(AppModule).compile();
    const r = request(app).get('/users/1').expect(403);

    await r;
    expect(() => r.expect(500)).toThrow('.expect() was called after the request was sent');
    expect(() => r.set('a', 'b')).toThrow('.set() was called after');
    expect(() => r.send({})).toThrow('.send() was called after');
    expect(() => r.query({ a: 1 })).toThrow('.query() was called after');
  });

  test('optional injections never see mocks, and enhancer classes are never mocked', async () => {
    const T = new InjectionToken<string>('T');

    class First {
      readonly v = inject(T);
    }
    class Second {
      readonly v = inject(T, { optional: true });
    }

    for (const providers of [
      [First, Second],
      [Second, First],
    ]) {
      const app = await Test.createTestingModule({ providers })
        .useMocker(() => 'MOCK')
        .compile();

      expect(app.get(First).v).toBe('MOCK');
      expect(app.get(Second).v).toBeUndefined();
    }

    let built = 0;

    class Gate implements CanActivate {
      constructor() {
        built++;
      }
      canActivate() {
        return true;
      }
    }
    @Controller('/g')
    @UseGuards(Gate)
    class G {
      @Get('/')
      get() {
        return 'ok';
      }
    }
    const app = await Test.createTestingModule({ controllers: [G] })
      .useMocker(() => ({ canActivate: () => false }))
      .compile();

    expect(app.get(Gate)).toEqual({ canActivate: expect.any(Function) }); // a missing token: mocked
    await request(app).get('/g').expect(200, 'ok'); // the guard itself is still built for real
    expect(built).toBe(1);
  });

  test('resolve(): keeps only scopes with hooks to run, uses the mocker, refuses after close()', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class PerRequest {}
    @Injectable({ scope: Scope.REQUEST })
    class WithHook {
      onRequestDestroy() {}
    }
    const MISSING = new InjectionToken<string>('MISSING');
    const app = await Test.createTestingModule({ providers: [Clock, PerRequest, WithHook] })
      .useMocker((t) => (t === MISSING ? 'mocked' : undefined))
      .compile();

    for (let i = 0; i < 100; i++) app.resolve(Clock);

    expect(app.resolve(MISSING)).toBe('mocked');
    expect(app['scopes'].size).toBe(0);
    app.resolve(PerRequest);
    expect(app['scopes'].size).toBe(0);
    app.resolve(WithHook);
    expect(app['scopes'].size).toBe(1);
    await app.close();
    expect(() => app.resolve(Clock)).toThrow('the testing module is closed');
  });

  test("a failed expectation's first stack frame is the test's .expect() line", async () => {
    const app = await Test.createTestingModule(AppModule).compile();
    const error = await request(app)
      .get('/users/1')
      .expect(201)
      .then(
        () => undefined,
        (e: unknown) => e as Error,
      );
    const frame = error?.stack?.split('\n').find((l) => l.trim().startsWith('at '));

    expect(frame).toContain('testing.test.ts');
  });

  test('request() edge cases: undefined body arg, send(undefined), empty json(), set-cookie', async () => {
    @Controller('/edge')
    class Edge {
      @Post('/echo')
      echo(ctx: Ctx<'/echo'>) {
        return { type: ctx.headers.get('content-type') };
      }
      @Get('/empty')
      empty() {
        return new Response(null, { status: 204 });
      }
      @Get('/cookies')
      cookies(ctx: Ctx<'/cookies'>) {
        ctx.cookies.set('a', '1');
        ctx.cookies.set('session', 'xyz');

        return 'ok';
      }
    }
    const app = await Test.createTestingModule({ controllers: [Edge] }).compile();
    const noBody: unknown = undefined;

    await request(app).post('/edge/echo').expect(200, noBody); // no body assertion
    await request(app).post('/edge/echo').send(undefined).expect(200, { type: null });
    await expect(request(app).get('/edge/empty').expect(204).json()).rejects.toThrow(
      'GET /edge/empty: expected a JSON body, got an empty one (status 204)',
    );
    await request(app)
      .get('/edge/cookies')
      .expect('set-cookie', /^session=xyz/)
      .expect('set-cookie', /^a=1/);
    const miss = await request(app)
      .get('/edge/cookies')
      .expect('set-cookie', /^nope=/)
      .then(
        () => '',
        (e: unknown) => (e as Error).message,
      );

    expect(miss).toContain('expected a set-cookie /^nope=/');
  });

  test('overrides that match nothing: tokens fail compile(), unused classes warn at close()', async () => {
    const NOWHERE = new InjectionToken<string>('NOWHERE');

    await expect(
      Test.createTestingModule(AppModule).overrideProvider(NOWHERE).useValue('x').compile(),
    ).rejects.toThrow('overrideProvider(InjectionToken(NOWHERE)) matched no provider');

    const warnings: string[] = [];
    const warn = spyOn(console, 'warn').mockImplementation((msg: string) => {
      warnings.push(msg);
    });

    try {
      class Unused {}
      const app = await Test.createTestingModule(AppModule)
        .overrideProvider(Unused)
        .useValue({})
        .overrideGuard(AuthGuard) // used only through @UseGuards(): counts once routes compile
        .useValue({ canActivate: () => true })
        .compile();

      await request(app).get('/users/1').expect(200);
      expect(warnings).toEqual([]);
      await app.close();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('Override of Unused was never used');
      expect(warnings[0]).not.toContain('AuthGuard');
    } finally {
      warn.mockRestore();
    }
  });

  test('a class first built through ModuleRef.resolve() in a handler is overridden, without warnings', async () => {
    class Lazy {
      readonly v: string = 'real';
    }
    class FakeLazy extends Lazy {
      override readonly v: string = 'fake';
    }
    class Factory {
      private readonly ref = inject(ModuleRef);
      make() {
        return this.ref.resolve(Lazy, new RequestScope());
      }
    }
    @Controller('/lazy')
    class C {
      private readonly f = inject(Factory);
      @Get('/')
      get() {
        return this.f.make().v;
      }
    }
    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const app = await Test.createTestingModule({ providers: [Factory], controllers: [C] })
        .overrideProvider(Lazy)
        .useClass(FakeLazy)
        .compile();

      await request(app).get('/lazy').expect(200, 'fake');
      await app.close();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test('a promise-keyed module override also applies where the same promise is exported', async () => {
    const K = new InjectionToken<string>('K');

    @Module({ providers: [{ provide: K, useValue: 'real' }], exports: [K] })
    class Cfg {}
    @Module({ providers: [{ provide: K, useValue: 'fake' }], exports: [K] })
    class FakeCfg {}
    const p = Promise.resolve<DynamicModule>({ module: Cfg });

    @Module({ imports: [p], exports: [p] })
    class Middle {}
    @Module({ imports: [Middle] })
    class Root {}
    expect((await Bunavel.create(Root)).get(K)).toBe('real');
    const app = await Test.createTestingModule(Root).overrideModule(p).useModule(FakeCfg).compile();

    expect(app.get(K)).toBe('fake');
  });
});
