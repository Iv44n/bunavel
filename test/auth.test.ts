import { Database } from 'bun:sqlite';
import { describe, expect, spyOn, test } from 'bun:test';
import { betterAuth as createBetterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import {
  Bunavel,
  Controller,
  Get,
  Injectable,
  InjectionToken,
  Module,
  Post,
  Test,
  UseGuards,
  inject,
  type RequestContext,
  type Ctx,
  type Mountable,
  Mount,
  type User,
} from 'bunavel';
import {
  AuthGuard,
  AuthModule,
  Can,
  Gate,
  Policy,
  Public,
  resolveUser,
  type Ability,
  type AbilityArgs,
} from 'bunavel/auth';
import { betterAuth, currentSession } from 'bunavel/auth/better-auth';
import type { adminStatement, statement, TestAuth } from './fixtures/better-auth';
import type { ProjectPolicy } from './better-auth-roles.test';

type AppUser = { id: string; email: string; role?: 'admin' | 'member' };
type Article = { id: string; authorId: string };

declare module 'bunavel' {
  interface Register {
    user: AppUser;
    policies: { article: ArticlePolicy; project: ProjectPolicy };
    abilities: { 'dashboard.view': []; 'report.export': [format: 'csv' | 'pdf'] };
    // Typed from the Better Auth access-control fixture (see better-auth-roles.test.ts).
    permissions: typeof statement;
    adminPermissions: typeof adminStatement;
    session: TestAuth['$Infer']['Session']['session'];
  }
}

// ---------- a feature module with a policy that injects its own service ----------
@Injectable()
class Articles {
  private readonly rows = new Map<string, Article>([
    ['1', { id: '1', authorId: 'u1' }],
    ['2', { id: '2', authorId: 'u2' }],
  ]);
  find(id: string) {
    return this.rows.get(id);
  }
}

@Policy('article')
class ArticlePolicy {
  private readonly articles = inject(Articles);
  before(user: User) {
    if (user.role === 'admin') return true;
  }
  update(user: User, article: Article) {
    return article.authorId === user.id;
  }
  publish(user: User, id: string) {
    return this.articles.find(id)?.authorId === user.id;
  }
}

@Controller('/articles')
class ArticlesController {
  private readonly articles = inject(Articles);
  private readonly gate = inject(Gate);

  @Get('/feed')
  @Public()
  feed(ctx: Ctx<'/feed'>) {
    return { viewer: ctx.user?.id ?? null };
  }

  @Post('/:id')
  async update(ctx: Ctx<'/:id'>) {
    const article = this.articles.find(ctx.params.id);

    if (!article) return null;

    await this.gate.authorize(ctx, 'article.update', article);

    return { updated: article.id };
  }

  @Post('/:id/publish')
  @Can('article.publish', (ctx) => [(ctx.params as { id: string }).id])
  publish(ctx: Ctx<'/:id/publish'>) {
    return { published: ctx.params.id };
  }

  @Get('/dashboard')
  @Can('dashboard.view')
  dashboard() {
    return { ok: true };
  }

  @Get('/typo')
  async typo(ctx: Ctx<'/typo'>) {
    // An unregistered ability name is a bug: it fails loudly instead of denying.
    await (this.gate.allows as (c: RequestContext, a: string) => Promise<boolean>)(
      ctx,
      'article.nope',
    );
  }
}

@Module({ providers: [Articles, ArticlePolicy], controllers: [ArticlesController] })
class ArticlesModule {}

// ---------- API-key authentication ----------
const users: Record<string, AppUser> = {
  k1: { id: 'u1', email: 'ada@x.io', role: 'member' },
  k2: { id: 'u2', email: 'bob@x.io', role: 'member' },
  kadmin: { id: 'u9', email: 'root@x.io', role: 'admin' },
};
let lookups = 0;

async function apiKeyApp() {
  lookups = 0;
  @Module({
    imports: [
      AuthModule.forRoot({
        authenticate: (ctx) => {
          lookups++;

          return users[ctx.headers.get('x-api-key') ?? ''] ?? null;
        },
      }),
      ArticlesModule,
    ],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  app.useGlobalGuards(AuthGuard);
  app.get(Gate).define('dashboard.view', (user) => user.role === 'admin');

  return app;
}

const as = (key?: string, method = 'GET'): RequestInit => ({
  method,
  headers: key ? { 'x-api-key': key } : {},
});

describe('AuthGuard', () => {
  test('401 without a user, 200 with one', async () => {
    const app = await apiKeyApp();

    expect((await app.handle('/articles/dashboard', as())).status).toBe(401);
    expect((await app.handle('/articles/dashboard', as('kadmin'))).status).toBe(200);
  });

  test('@Public() routes allow anonymous users but still see a signed-in one', async () => {
    const app = await apiKeyApp();

    expect(await (await app.handle('/articles/feed', as())).json()).toEqual({ viewer: null });
    expect(await (await app.handle('/articles/feed', as('k1'))).json()).toEqual({ viewer: 'u1' });
  });

  test('stacked AuthGuard + @Can authenticate once per request', async () => {
    const app = await apiKeyApp();

    await app.handle('/articles/1/publish', as('k1', 'POST'));
    expect(lookups).toBe(1);
  });
});

describe('Gate and policies', () => {
  test('policy methods: owner allowed, other user 403, admin allowed via before()', async () => {
    const app = await apiKeyApp();

    expect((await app.handle('/articles/1', as('k1', 'POST'))).status).toBe(200);
    expect((await app.handle('/articles/1', as('k2', 'POST'))).status).toBe(403);
    expect((await app.handle('/articles/1', as('kadmin', 'POST'))).status).toBe(200);
  });

  test('@Can with an argument resolver uses policy dependencies', async () => {
    const app = await apiKeyApp();

    expect(await (await app.handle('/articles/2/publish', as('k2', 'POST'))).json()).toEqual({
      published: '2',
    });
    expect((await app.handle('/articles/2/publish', as('k1', 'POST'))).status).toBe(403);
  });

  test('@Can with a defined ability', async () => {
    const app = await apiKeyApp();

    expect((await app.handle('/articles/dashboard', as('k1'))).status).toBe(403);
    expect((await app.handle('/articles/dashboard', as('kadmin'))).status).toBe(200);
  });

  test('gate.before overrides, and works with a plain user (no request)', async () => {
    const app = await apiKeyApp();
    const gate = app.get(Gate);

    gate.define('report.export', (_user, format) => format === 'csv');
    expect(await gate.allows(users.k1!, 'report.export', 'csv')).toBe(true);
    expect(await gate.allows(users.k1!, 'report.export', 'pdf')).toBe(false);
    gate.before((user, ability) =>
      ability === 'report.export' && user.id === 'u2' ? false : undefined,
    );
    expect(await gate.allows(users.k2!, 'report.export', 'csv')).toBe(false);
    await expect(gate.authorize(users.k2!, 'report.export', 'csv')).rejects.toThrow(/Not allowed/);
  });

  test('an unknown ability fails loudly (500), not as a silent deny', async () => {
    const app = await apiKeyApp();
    const original = console.error;

    console.error = () => {};

    try {
      expect((await app.handle('/articles/typo', as('k1'))).status).toBe(500);
    } finally {
      console.error = original;
    }
  });

  test('two policies with the same name fail startup', async () => {
    @Policy('article')
    class Dupe {}
    @Module({
      imports: [AuthModule.forRoot({ authenticate: () => users.k1 }), ArticlesModule],
      providers: [Dupe],
    })
    class M {}
    const app = await Bunavel.create(M);

    await expect(app.init()).rejects.toThrow(/Two policies are named 'article'/);
  });

  test('define() in a constructor (before policies exist) does not hide policies', async () => {
    class EarlyDefiner {
      constructor() {
        inject(Gate).define('dashboard.view', () => true);
      }
    }
    @Module({
      imports: [AuthModule.forRoot({ authenticate: () => users.k1 })],
      providers: [EarlyDefiner],
    })
    class Early {}
    @Module({ imports: [Early, ArticlesModule] })
    class M {}
    const app = await Bunavel.create(M);

    await app.init();
    expect(
      await app.get(Gate).allows(users.k1!, 'article.update', { id: '1', authorId: 'u1' }),
    ).toBe(true);
  });

  test('inherited Object members are not abilities; define() cannot shadow a policy', async () => {
    const app = await apiKeyApp();
    const gate = app.get(Gate) as unknown as {
      allows(u: unknown, a: string): Promise<boolean>;
      define(a: string, f: () => boolean): unknown;
    };

    await expect(gate.allows(users.k1, 'article.toString')).rejects.toThrow(/Unknown ability/);
    await expect(gate.allows(users.k1, 'article.constructor')).rejects.toThrow(/Unknown ability/);
    // After startup the collision is reported immediately...
    await app.init();
    expect(() => gate.define('article.archive', () => true)).toThrow(
      /belongs to the 'article' policy/,
    );
    // ...before startup, it fails startup.
    const early = await apiKeyApp();

    (early.get(Gate) as unknown as typeof gate).define('article.archive', () => true);
    await expect(early.init()).rejects.toThrow(/belongs to the 'article' policy/);
  });

  test('authenticator can be swapped in tests', async () => {
    @Module({ imports: [AuthModule.forRoot({ authenticate: () => null }), ArticlesModule] })
    class M {}
    const { Authenticator } = await import('bunavel/auth');
    const app = await Test.createTestingModule(M)
      .overrideProvider(Authenticator)
      .useValue({ authenticate: () => users.kadmin })
      .compile();

    app.useGlobalGuards(AuthGuard);
    expect((await app.handle('/articles/1', { method: 'POST' })).status).toBe(200);
  });
});

describe('review fixes', () => {
  test('a falsy authenticate() result is anonymous', async () => {
    @Controller('/p')
    class P {
      @Get('/')
      p() {
        return 'secret';
      }
    }

    for (const value of [false, '', 0]) {
      @Module({
        imports: [AuthModule.forRoot({ authenticate: () => value as never })],
        controllers: [P],
      })
      class M {}
      const app = await Bunavel.create(M);

      app.useGlobalGuards(AuthGuard);
      expect((await app.handle('/p')).status).toBe(401);
    }
  });

  test('concurrent gate checks share one lookup and both see the user', async () => {
    let calls = 0;

    @Controller('/c')
    class C {
      private readonly gate = inject(Gate);
      @Get('/')
      async both(ctx: Ctx<'/'>) {
        return Promise.all([
          this.gate.allows(ctx, 'dashboard.view'),
          this.gate.allows(ctx, 'report.export', 'csv'),
        ]);
      }
    }
    @Module({
      imports: [
        AuthModule.forRoot({
          authenticate: async () => {
            calls++;
            await Bun.sleep(5);

            return users.kadmin;
          },
        }),
      ],
      controllers: [C],
    })
    class M {}
    const app = await Bunavel.create(M);

    app
      .get(Gate)
      .define('dashboard.view', () => true)
      .define('report.export', () => true);
    expect(await (await app.handle('/c')).json()).toEqual([true, true]);
    expect(calls).toBe(1);
  });

  test('a failed lookup is not remembered as anonymous', async () => {
    let attempt = 0;
    const authenticator = {
      authenticate: () => {
        if (++attempt === 1) throw new Error('db blip');

        return users.k1;
      },
    };
    const ctx = { user: undefined, state: new Map() } as unknown as RequestContext;

    await expect(resolveUser(ctx, authenticator)).rejects.toThrow('db blip');
    expect(await resolveUser(ctx, authenticator)).toEqual(users.k1);
  });

  test('@Can answers 401 before running its resolver', async () => {
    let resolved = 0;

    @Controller('/r')
    class R {
      @Post('/:id')
      @Can('article.update', async () => {
        resolved++;

        return [{ id: '1', authorId: 'u1' }];
      })
      update() {
        return 'ok';
      }
    }
    @Module({
      imports: [AuthModule.forRoot({ authenticate: () => null }), ArticlesModule],
      controllers: [R],
    })
    class M {}
    const app = await Bunavel.create(M);

    expect((await app.handle('/r/1', { method: 'POST' })).status).toBe(401);
    expect(resolved).toBe(0);
  });

  test('mount paths must be literal and explicit', async () => {
    for (const bad of ['', '//', 'api', '/api/:id', '/files/*', '/a//b']) {
      @Module({})
      class M {}
      const app = await Bunavel.create(M);

      app.mount(bad, () => new Response());
      expect(() => app.routes()).toThrow(/Invalid mount path/);
    }
  });
});

/** A library-style thenable (Prisma/Drizzle/Knex queries): not a native Promise. */
// oxlint-disable-next-line unicorn/no-thenable -- deliberately a thenable
const thenable = <T>(value: T) => ({ then: (resolve: (v: T) => unknown) => resolve(value) });

describe('synchronous fast path', () => {
  test('a thenable authenticator result is awaited, not taken as the user', async () => {
    @Controller('/t')
    class T {
      @Get('/')
      t(ctx: Ctx<'/'>) {
        return { id: ctx.user?.id ?? null };
      }
    }

    for (const [value, status] of [
      [null, 401],
      [users.k1, 200],
    ] as const) {
      @Module({
        imports: [AuthModule.forRoot({ authenticate: () => thenable(value) as never })],
        controllers: [T],
      })
      class M {}
      const app = await Bunavel.create(M);

      app.useGlobalGuards(AuthGuard);
      const res = await app.handle('/t');

      expect(res.status).toBe(status);

      if (status === 200) expect(await res.json()).toEqual({ id: 'u1' });
    }
  });

  test('arrays (e.g. empty query rows) are anonymous', async () => {
    @Controller('/a')
    class A {
      @Get('/')
      a() {
        return 'secret';
      }
    }
    @Module({
      imports: [AuthModule.forRoot({ authenticate: () => [] as never })],
      controllers: [A],
    })
    class M {}
    const app = await Bunavel.create(M);

    app.useGlobalGuards(AuthGuard);
    expect((await app.handle('/a')).status).toBe(401);
  });

  test('a thenable verdict from a policy or before() is honoured', async () => {
    const app = await apiKeyApp();
    const gate = app.get(Gate);

    gate.define('report.export', () => thenable(false) as never);
    expect(await gate.allows(users.kadmin!, 'report.export', 'csv')).toBe(false);
    gate.before(() => thenable(true) as never);
    expect(await gate.allows(users.k1!, 'report.export', 'csv')).toBe(true);
  });

  test("a before() registered during an async check doesn't displace the policy's before()", async () => {
    const app = await apiKeyApp();
    const gate = app.get(Gate);
    // ArticlePolicy.before allows admins; the policy method itself would deny this admin.
    let release: (() => void) | undefined;

    gate.before(() => new Promise<undefined>((resolve) => (release = () => resolve(undefined))));
    const pending = gate.allows(users.kadmin!, 'article.update', {
      id: '9',
      authorId: 'someone-else',
    });

    // oxlint-disable-next-line eslint/no-unmodified-loop-condition -- set by the before() callback
    while (!release) await Bun.sleep(0); // the check is now suspended in the async before()

    gate.before(() => undefined);
    release!();
    expect(await pending).toBe(true);
  });

  test('@Can uses a replaced Gate: a test double, or a subclass overriding authorize()', async () => {
    const seen: string[] = [];
    const app = await Test.createTestingModule(
      (() => {
        @Module({
          imports: [
            AuthModule.forRoot({
              authenticate: (ctx) => users[ctx.headers.get('x-api-key') ?? ''] ?? null,
            }),
            ArticlesModule,
          ],
        })
        class M {}

        return M;
      })(),
    )
      .overrideProvider(Gate)
      .useValue({
        authorize: async (_user: unknown, ability: string) => void seen.push(ability),
      } as unknown as Gate)
      .compile();

    app.useGlobalGuards(AuthGuard);
    expect((await app.handle('/articles/dashboard', as('k1'))).status).toBe(200);
    expect(seen).toEqual(['dashboard.view']);

    let subjectHadHeaders = false;

    class AuditedGate extends Gate {
      override async authorize<A extends Ability>(
        subject: Parameters<Gate['authorize']>[0],
        ability: A,
        ...args: AbilityArgs<A>
      ) {
        // An override still receives the request context (URL, headers, session), not just the user.
        subjectHadHeaders = (subject as { headers?: unknown }).headers instanceof Headers;
        seen.push(`audited:${ability}`);

        return super.authorize(subject, ability, ...args);
      }
    }
    const audited = await Test.createTestingModule(
      (() => {
        @Module({
          imports: [
            AuthModule.forRoot({
              authenticate: (ctx) => users[ctx.headers.get('x-api-key') ?? ''] ?? null,
            }),
            ArticlesModule,
          ],
        })
        class M {}

        return M;
      })(),
    )
      .overrideProvider(Gate)
      .useClass(AuditedGate)
      .compile();

    audited.useGlobalGuards(AuthGuard);
    expect((await audited.handle('/articles/1/publish', as('k1', 'POST'))).status).toBe(200);
    expect(seen).toContain('audited:article.publish');
    expect(subjectHadHeaders).toBe(true);
  });

  test('a spy on a policy method applies even after the ability was first checked', async () => {
    const app = await apiKeyApp();

    expect((await app.handle('/articles/1/publish', as('k1', 'POST'))).status).toBe(200);
    const spy = spyOn(ArticlePolicy.prototype, 'publish').mockReturnValue(false);

    try {
      expect((await app.handle('/articles/1/publish', as('k1', 'POST'))).status).toBe(403);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  test('a spy on Gate.prototype.authorize sees @Can checks', async () => {
    const app = await apiKeyApp();
    const spy = spyOn(Gate.prototype, 'authorize');

    try {
      expect((await app.handle('/articles/1/publish', as('k1', 'POST'))).status).toBe(200);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  test('the stock Gate authorizes synchronously when the checks are synchronous', async () => {
    const app = await apiKeyApp();

    await app.init();
    const gate = app.get(Gate) as unknown as Record<
      symbol,
      (user: AppUser, ability: string, args: unknown[]) => unknown
    >;
    const AUTHORIZE_USER = Symbol.for('bunavel:gate:authorize-user');

    expect(gate[AUTHORIZE_USER]!(users.kadmin!, 'dashboard.view', [])).toBeUndefined(); // not a promise
    expect(gate[AUTHORIZE_USER]!(users.k1!, 'article.publish', ['1'])).toBeUndefined();
    expect(() => gate[AUTHORIZE_USER]!(users.k2!, 'article.publish', ['1'])).toThrow(/Not allowed/);
  });

  test('a synchronously throwing authenticator becomes a 500, and is retried next time', async () => {
    let calls = 0;

    @Controller('/boom')
    class B {
      @Get('/')
      b() {
        return 'ok';
      }
    }
    @Module({
      imports: [
        AuthModule.forRoot({
          authenticate: () => {
            if (++calls === 1) throw new Error('db down');

            return users.k1!;
          },
        }),
      ],
      controllers: [B],
    })
    class M {}
    const app = await Bunavel.create(M);

    app.useGlobalGuards(AuthGuard);
    const original = console.error;

    console.error = () => {};

    try {
      expect((await app.handle('/boom')).status).toBe(500);
    } finally {
      console.error = original;
    }

    expect((await app.handle('/boom')).status).toBe(200);
  });

  test('a synchronous authenticator and policy keep guards promise-free', async () => {
    const app = await apiKeyApp();

    await app.init();
    const guard = app.get(AuthGuard);
    const ctx = {
      user: undefined,
      headers: new Headers({ 'x-api-key': 'k1' }),
      route: { metadata: new Map() },
    } as never;

    expect(guard.canActivate(ctx)).toBe(true); // a plain boolean, not a promise
  });
});

describe('mounts', () => {
  test('app.mount serves a prefix, bypasses guards, and loses to specific controller routes', async () => {
    @Controller('/ext')
    class Ext {
      @Get('/health')
      health() {
        return 'controller';
      }
    }
    @Module({ imports: [AuthModule.forRoot({ authenticate: () => null })], controllers: [Ext] })
    class M {}
    const app = await Bunavel.create(M);

    app.useGlobalGuards(AuthGuard);
    app.mount('/ext', (req) => new Response(`mounted ${req.method} ${new URL(req.url).pathname}`));
    expect(await (await app.handle('/ext/anything/deep', { method: 'PATCH' })).text()).toBe(
      'mounted PATCH /ext/anything/deep',
    );
    expect(await (await app.handle('/ext')).text()).toBe('mounted GET /ext');
    expect((await app.handle('/ext/health')).status).toBe(401);
    expect(app.routeList()).toContainEqual({
      method: '*',
      path: '/ext/*',
      controller: 'mount',
      handler: 'fetch',
    });
    expect(() => app.mount('/late', () => new Response())).toThrow(/before listen/);
  });

  test('@Mount providers with a null path are skipped; thrown errors become 500', async () => {
    @Mount()
    class Off implements Mountable {
      readonly path = null;
      fetch() {
        return new Response('never');
      }
    }
    @Mount()
    class Boom implements Mountable {
      readonly path = '/boom';
      fetch(): Response {
        throw new Error('kaboom');
      }
    }
    @Module({ providers: [Off, Boom] })
    class M {}
    const app = await Bunavel.create(M);
    const original = console.error;

    console.error = () => {};

    try {
      expect((await app.handle('/boom/x')).status).toBe(500);
    } finally {
      console.error = original;
    }

    expect(app.routeList().some((r) => r.controller === 'Off')).toBe(false);
  });
});

describe('Better Auth', () => {
  async function setup() {
    const auth = createBetterAuth({
      database: new Database(':memory:'),
      emailAndPassword: { enabled: true },
      secret: crypto.randomUUID() + crypto.randomUUID(),
      baseURL: 'http://localhost',
      logger: { disabled: true },
      // Refresh on every request so the rolling-session path is exercised.
      session: { updateAge: 0 },
    });

    await (await getMigrations(auth.options)).runMigrations();

    return auth;
  }

  @Controller('/me')
  class MeController {
    @Get('/')
    me(ctx: Ctx<'/'>) {
      const session = currentSession(ctx);

      return { email: ctx.user?.email, sessionUser: session?.userId === ctx.user?.id };
    }
  }

  test('sign up through the mounted handler, then the session cookie authenticates', async () => {
    const auth = await setup();

    @Module({ imports: [AuthModule.forRoot({ ...betterAuth(auth) })], controllers: [MeController] })
    class M {}
    const app = await Bunavel.create(M);

    app.useGlobalGuards(AuthGuard);

    expect((await app.handle('/me')).status).toBe(401);
    const signUp = await app.handle('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ada@x.io', password: 'password123', name: 'Ada' }),
    });

    expect(signUp.status).toBe(200);
    const cookie = signUp.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    const me = await app.handle('/me', { headers: { cookie } });

    expect(await me.json()).toEqual({ email: 'ada@x.io', sessionUser: true });
    // The rolled session cookie from getSession reaches the response, unchanged
    // byte-for-byte, and it keeps working on the next request.
    const rolled = me.headers
      .getSetCookie()
      .find((c) => c.startsWith('better-auth.session_token='));

    expect(rolled).toBeDefined();
    const rolledPair = rolled!.split(';')[0]!;

    expect(rolledPair).not.toContain('%25');
    const next = await app.handle('/me', { headers: { cookie: rolledPair } });

    expect(next.status).toBe(200);
  });

  test('forRootAsync resolves the instance from DI', async () => {
    const auth = await setup();
    const AUTH = new InjectionToken<typeof auth>('AUTH');

    @Module({ providers: [{ provide: AUTH, useValue: auth }], exports: [AUTH] })
    class AuthConfig {}
    @Module({
      imports: [
        AuthModule.forRootAsync({
          imports: [AuthConfig],
          inject: [AUTH],
          useFactory: (a: typeof auth) => betterAuth(a),
        }),
      ],
      controllers: [MeController],
    })
    class M {}
    const app = await Bunavel.create(M);

    expect((await app.handle('/api/auth/ok')).status).toBe(200);
    expect(app.routeList()).toContainEqual({
      method: '*',
      path: '/api/auth/*',
      controller: 'AuthMount',
      handler: 'fetch',
    });
  });
});

// ---------- compile-time checks ----------
class TypeChecks {
  // @ts-expect-error unknown ability
  @Can('article.destroy')
  a() {}
  // @ts-expect-error ability with args needs a resolver
  @Can('article.update')
  b() {}
  @Can('article.update', async () => [{ id: '1', authorId: 'u1' }])
  c() {}
  async d(gate: Gate, user: AppUser) {
    // @ts-expect-error wrong argument type
    await gate.allows(user, 'report.export', 'xml');
    // @ts-expect-error 'before' is not an ability
    await gate.allows(user, 'article.before');
    await gate.allows(user, 'report.export', 'csv');
  }
}
void TypeChecks;
void UseGuards;
