import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Injectable,
  InjectionToken,
  Module,
  Post,
  REQUEST,
  Scope,
  inject,
  validationErrors,
  type Application,
} from 'bunavel';
import {
  Inngest,
  InngestEventValidationError,
  InngestFunction,
  InngestModule,
  InngestRegistry,
  cron,
  eventType,
  staticSchema,
  type InngestContext,
  type InngestModuleOptions,
} from 'bunavel/inngest';
import { EventEmitter, EventsModule, OnEvent } from 'bunavel/events';
import { z } from 'zod';
import { rawRequest, type RawTarget } from './fixtures/raw-http';
import { listenLocal, serveLocal } from './fixtures/listen';

// ---- events, declared once ----

const ping = eventType('test/ping', { schema: z.object({ n: z.number() }) });
const orderPlaced = eventType('shop/order.placed', {
  schema: z.object({ orderId: z.string(), total: z.number() }),
});
const approved = eventType('shop/order.approved', {
  schema: staticSchema<{ orderId: string; by: string }>(),
});
const bare = eventType('test/bare');
const inngestEvents = [ping, orderPlaced, approved, bare] as const;

declare module 'bunavel' {
  interface Register {
    inngestEvents: typeof inngestEvents;
  }
}

// ---- a fake Inngest API (dev server endpoints the SDK calls) ----

type Hit = { method: string; path: string; body: unknown };
const hits: Hit[] = [];
const api = serveLocal({
  async fetch(req) {
    const text = await req.text();

    hits.push({
      method: req.method,
      path: new URL(req.url).pathname,
      body: text ? JSON.parse(text) : undefined,
    });

    if (new URL(req.url).pathname.startsWith('/e/'))
      return Response.json({ status: 200, ids: ['evt_1'] });

    return Response.json({ ok: true, modified: true });
  },
});

afterAll(() => api.stop(true));

const devClient = { isDev: true, baseUrl: api.url.href } as const;

const apps: Application[] = [];

async function boot(root: Parameters<typeof Bunavel.create>[0]): Promise<Application> {
  const app = await Bunavel.create(root);

  apps.push(app);
  await app.init();

  return app;
}

afterEach(async () => {
  hits.length = 0;

  while (apps.length) await apps.pop()!.close();
});

/** The body Inngest POSTs to run a function from its first step. */
function runRequest(fnId: string, event: { name: string; data: unknown }) {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      event,
      events: [event],
      steps: {},
      ctx: { run_id: 'run_1', attempt: 0, fn_id: fnId, stack: { stack: [], current: 0 } },
      version: 1,
    }),
  };
}

class Pricing {
  readonly bonus = 42;
}

class Orders {
  private readonly pricing = inject(Pricing);

  @InngestFunction({ id: 'on-ping', triggers: [ping], retries: 2 })
  async onPing({ event, step }: InngestContext<[typeof ping]>) {
    return step.run('add', () => this.pricing.bonus + event.data.n);
  }

  @InngestFunction({ id: 'nightly', triggers: [cron('TZ=UTC 0 3 * * *'), orderPlaced] })
  async nightly({ event }: InngestContext<[{ cron: string }, typeof orderPlaced]>) {
    return event.name;
  }
}

// Made exactly as in Inngest's own guides: a client and createFunction() at module level.
const legacyClient = new Inngest({ id: 'test-app', ...devClient });
const legacy = legacyClient.createFunction(
  { id: 'legacy', triggers: { event: 'test/legacy' } },
  async () => 'legacy ok',
);

@Module({
  imports: [
    InngestModule.forRoot({
      id: 'test-app',
      ...devClient,
      events: inngestEvents,
      functions: [legacy],
    }),
  ],
  providers: [Pricing, Orders],
})
class AppModule {}

/** The app in cloud mode (signature checks on), listening on a port. */
async function listenCloud(
  serve?: InngestModuleOptions['serve'],
  listen: { idleTimeout?: number } = {},
) {
  @Module({
    imports: [
      InngestModule.forRoot({
        id: 'prod-app',
        isDev: false,
        baseUrl: api.url.href,
        signingKey: 'signkey-test-0123456789abcdef0123456789abcdef',
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        serve,
        idleTimeout: listen.idleTimeout,
      }),
    ],
    providers: [Pricing, Orders],
  })
  class Prod {}
  const app = await Bunavel.create(Prod);

  apps.push(app);

  return listenLocal(app, { reusePort: false, ...listen });
}

/** Write one raw HTTP request, keep the socket open: when does the server close it? */
async function rawExchange(server: RawTarget, request: string, maxMs: number) {
  const start = Date.now();
  const res = await rawRequest(server, request, { untilClose: true, timeout: maxMs });

  return { status: res.statusLine, closedAfter: Date.now() - start };
}

describe('serving functions', () => {
  test('decorated methods and plain functions are collected at boot', async () => {
    const app = await boot(AppModule);
    const registry = app.get(InngestRegistry);

    expect(registry.list().map((f) => f.opts.id)).toEqual(['legacy', 'on-ping', 'nightly']);
    expect(registry.get('on-ping')?.opts.retries).toBe(2);

    // GET is the SDK's introspection.
    const res = await app.handle('/api/inngest');

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ function_count: 3, mode: 'dev' });
  });

  test('PUT syncs every function with the dev server', async () => {
    const app = await boot(AppModule);
    const res = await app.handle('/api/inngest', { method: 'PUT' });

    expect(res.status).toBe(200);
    const register = hits.find((h) => h.path === '/fn/register');
    const body = register?.body as {
      appName: string;
      url: string;
      framework: string;
      functions: Array<{ id: string; triggers: unknown[] }>;
    };

    expect(body.appName).toBe('test-app');
    expect(body.framework).toBe('bun');
    expect(body.url).toBe('http://localhost/api/inngest');
    expect(body.functions.map((f) => [f.id, f.triggers])).toEqual([
      ['test-app-legacy', [{ event: 'test/legacy' }]],
      ['test-app-on-ping', [{ event: 'test/ping' }]],
      ['test-app-nightly', [{ cron: 'TZ=UTC 0 3 * * *' }, { event: 'shop/order.placed' }]],
    ]);
  });

  test('a run calls the method on the provider instance (DI works)', async () => {
    const app = await boot(AppModule);
    const res = await app.handle(
      '/api/inngest?fnId=test-app-on-ping&stepId=step',
      runRequest('test-app-on-ping', { name: 'test/ping', data: { n: 1 } }),
    );

    // 206: the step ran and its result goes back to Inngest to be memoized.
    expect(res.status).toBe(206);
    const [op] = (await res.json()) as Array<{ op: string; data: unknown }>;

    expect(op).toMatchObject({ op: 'StepRun', data: 43 });
  });

  test("a step that outlasts Bun's idleTimeout isn't reset", async () => {
    class Slow {
      @InngestFunction({ id: 'slow', triggers: [ping] })
      async run({ step }: InngestContext<[typeof ping]>) {
        return step.run('wait', async () => {
          await Bun.sleep(5000);

          return 'done';
        });
      }
    }
    @Module({
      imports: [InngestModule.forRoot({ id: 'slow-app', ...devClient })],
      providers: [Slow],
    })
    class SlowModule {}
    const app = await Bunavel.create(SlowModule);

    apps.push(app);
    const server = await listenLocal(app, {
      reusePort: false,
      idleTimeout: 1,
    });
    const res = await fetch(
      new URL('/api/inngest?fnId=slow-app-slow&stepId=step', server.url),
      runRequest('slow-app-slow', { name: 'test/ping', data: { n: 1 } }),
    );

    expect(res.status).toBe(206);
    expect(await res.json()).toMatchObject([{ op: 'StepRun', data: 'done' }]);
  }, 15_000);

  test('the mounted route takes large payloads through Bun.serve (no route body limit)', async () => {
    const app = await Bunavel.create(AppModule);

    apps.push(app);
    const server = await listenLocal(app, { reusePort: false });
    const big = { name: 'test/ping', data: { n: 1, blob: 'x'.repeat(12 * 1024 * 1024) } };
    const res = await fetch(
      new URL('/api/inngest?fnId=test-app-on-ping&stepId=step', server.url),
      runRequest('test-app-on-ping', big),
    );

    expect(res.status).toBe(206);
  });

  test('only the exact path is mounted; `path` moves it and null disables it', async () => {
    let app = await boot(AppModule);

    expect((await app.handle('/api/inngest/other')).status).toBe(404);

    @Module({ imports: [InngestModule.forRoot({ id: 'x', ...devClient, path: '/jobs/inngest' })] })
    class Moved {}
    app = await boot(Moved);
    expect((await app.handle('/jobs/inngest')).status).toBe(200);
    expect((await app.handle('/api/inngest')).status).toBe(404);

    @Module({ imports: [InngestModule.forRoot({ id: 'x', ...devClient, path: null })] })
    class SendOnly {}
    app = await boot(SendOnly);
    expect((await app.handle('/api/inngest')).status).toBe(404);
    expect(app.get(Inngest).id).toBe('x');
  });

  test('cloud mode refuses unsigned runs, syncs and introspection', async () => {
    const server = await listenCloud();
    const url = new URL('/api/inngest', server.url);
    const run = await fetch(
      new URL('?fnId=prod-app-on-ping&stepId=step', url),
      runRequest('prod-app-on-ping', { name: 'test/ping', data: { n: 1 } }),
    );

    expect(run.status).toBe(401);
    expect((await fetch(url)).status).toBe(401);

    // The SDK would otherwise register the URL built from this Host, signed with our key.
    const put = await fetch(url, { method: 'PUT', headers: { host: 'evil.example' } });

    expect(put.status).toBe(401);
    expect(hits.filter((h) => h.path === '/fn/register')).toHaveLength(0);
  });

  test('unsigned sync is opt-in; serveOrigin pins the registered URL', async () => {
    const server = await listenCloud({
      enableUnauthedSync: true,
      serveOrigin: 'https://api.example.com',
    });
    const put = await fetch(new URL('/api/inngest', server.url), {
      method: 'PUT',
      headers: { host: 'evil.example' },
    });

    expect(put.status).toBe(200);
    const register = hits.find((h) => h.path === '/fn/register');

    expect(register?.body).toMatchObject({ url: 'https://api.example.com/api/inngest' });
  });

  for (const value of ['', 'yes']) {
    test(`INNGEST_ENABLE_UNAUTHED_SYNC=${JSON.stringify(value)} doesn't enable unsigned sync`, async () => {
      const before = process.env.INNGEST_ENABLE_UNAUTHED_SYNC;

      process.env.INNGEST_ENABLE_UNAUTHED_SYNC = value;

      try {
        const server = await listenCloud();
        const put = await fetch(new URL('/api/inngest', server.url), {
          method: 'PUT',
          headers: { host: 'evil.example' },
        });

        expect(put.status).toBe(401);
        expect(hits.filter((h) => h.path === '/fn/register')).toHaveLength(0);
      } finally {
        if (before === undefined) delete process.env.INNGEST_ENABLE_UNAUTHED_SYNC;
        else process.env.INNGEST_ENABLE_UNAUTHED_SYNC = before;
      }
    });
  }

  test('keep-alive sockets are idle-reaped again after a GET or a run', async () => {
    // Bun checks idle sockets on a 4s tick: with idleTimeout 5 a socket closes no sooner than 4s
    // after its last byte on any Bun (4–8s on 1.4.x). With 1s the next tick, which may come at
    // once, closes it, so that would not tell the idle reaper from an early hang-up.
    @Module({
      imports: [InngestModule.forRoot({ id: 'test-app', ...devClient, idleTimeout: 5 })],
      providers: [Pricing, Orders],
    })
    class Reaped {}
    const app = await Bunavel.create(Reaped);

    apps.push(app);
    const server = await listenLocal(app, {
      reusePort: false,
      idleTimeout: 5,
    });
    const body = runRequest('test-app-on-ping', { name: 'test/ping', data: { n: 1 } }).body;
    const [get, run] = await Promise.all([
      rawExchange(server, 'GET /api/inngest HTTP/1.1\r\nHost: x\r\n\r\n', 9_500),
      rawExchange(
        server,
        'POST /api/inngest?fnId=test-app-on-ping&stepId=step HTTP/1.1\r\nHost: x\r\n' +
          `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
        9_500,
      ),
    ]);

    expect(get.status).toBe('HTTP/1.1 200 OK');
    expect(run.status).toStartWith('HTTP/1.1 206');
    // rawExchange fails if a socket stays open past 9.5s (a run that left the timeout off), and
    // a close before 4s would be a hang-up, not the idle reaper.
    expect(get.closedAfter).toBeGreaterThanOrEqual(3900);
    expect(run.closedAfter).toBeGreaterThanOrEqual(3900);
  }, 20_000);

  test('a body already read by middleware is an error, not a quiet 400', async () => {
    const app = await Bunavel.create(AppModule);

    apps.push(app);
    app.use(async (ctx, next) => {
      await ctx.req.text();

      return next();
    });
    await app.init();
    const errors = spyOn(console, 'error').mockImplementation(() => {});

    try {
      const res = await app.handle(
        '/api/inngest?fnId=test-app-on-ping&stepId=step',
        runRequest('test-app-on-ping', { name: 'test/ping', data: { n: 1 } }),
      );

      expect(res.status).toBe(500);
      expect(errors).toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  test('a stalled upload is still reset by idleTimeout', async () => {
    const server = await listenCloud(undefined, { idleTimeout: 1 });
    const state = { closed: false };
    const socket = await Bun.connect({
      hostname: server.hostname!,
      port: server.port!,
      socket: {
        open(s) {
          s.write(
            'POST /api/inngest HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{"a":',
          );
        },
        data() {},
        close() {
          state.closed = true;
        },
        error() {},
      },
    });
    const deadline = Date.now() + 9000;

    while (!state.closed && Date.now() < deadline) await Bun.sleep(100);

    const resetByServer = state.closed;

    socket.end();
    expect(resetByServer).toBe(true);
  }, 15_000);

  test('forRootAsync reads options from DI', async () => {
    const APP_ID = new InjectionToken<string>('APP_ID');

    @Module({ providers: [{ provide: APP_ID, useValue: 'async-app' }], exports: [APP_ID] })
    class Config {}
    @Module({
      imports: [
        InngestModule.forRootAsync({
          imports: [Config],
          inject: [APP_ID],
          useFactory: async (id: string) => ({ id, ...devClient }),
        }),
      ],
      providers: [Pricing, Orders],
    })
    class Async {}
    const app = await boot(Async);

    expect(app.get(Inngest).id).toBe('async-app');
    expect(app.get(InngestRegistry).list()).toHaveLength(2);
  });
});

describe('onFailure', () => {
  class Alerts {
    readonly sent: string[] = [];
    notify(message: string) {
      this.sent.push(message);
    }
  }

  class Billing {
    readonly alerts = inject(Alerts);

    @InngestFunction({
      id: 'charge',
      triggers: [ping],
      retries: 0,
      // `this` is the provider instance, as in the handler.
      onFailure(this: Billing, { error }) {
        this.alerts.notify(`charge failed: ${error.message}`);

        return 'alerted';
      },
    })
    async charge() {
      throw new Error('card declined');
    }
  }

  test('runs with the provider as `this`, so injected services work', async () => {
    @Module({
      imports: [InngestModule.forRoot({ id: 'test-app', ...devClient })],
      providers: [Alerts, Billing],
    })
    class FailureApp {}
    const app = await boot(FailureApp);
    const failed = {
      name: 'inngest/function.failed',
      data: {
        function_id: 'test-app-charge',
        run_id: 'run_0',
        error: { name: 'Error', message: 'card declined' },
        event: { name: 'test/ping', data: { n: 1 } },
      },
    };
    const res = await app.handle(
      '/api/inngest?fnId=test-app-charge-failure&stepId=step',
      runRequest('test-app-charge-failure', failed),
    );

    expect(res.status).toBe(206);
    expect(await res.json()).toMatchObject([{ op: 'RunComplete', data: 'alerted' }]);
    expect(app.get(Alerts).sent).toEqual(['charge failed: card declined']);
  });
});

describe('sending events', () => {
  test('inject(Inngest) sends typed events; plain payloads are validated by their schema', async () => {
    const app = await boot(AppModule);
    const inngest = app.get(Inngest);

    expect(await inngest.send({ name: 'test/ping', data: { n: 1 } })).toEqual({ ids: ['evt_1'] });
    await inngest.send([orderPlaced.create({ orderId: 'o1', total: 10 })]);
    const sent = hits.filter((h) => h.path.startsWith('/e/')).map((h) => h.body);

    expect(sent).toMatchObject([
      [{ name: 'test/ping', data: { n: 1 } }],
      [{ name: 'shop/order.placed', data: { orderId: 'o1', total: 10 } }],
    ]);

    hits.length = 0;
    const bad = { name: 'test/ping', data: { n: 'one' } } as unknown as {
      name: 'test/ping';
      data: { n: number };
    };
    const error = await inngest.send(bad).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(InngestEventValidationError);
    expect(error).toMatchObject({
      name: 'InngestEventValidationError',
      eventName: 'test/ping',
      issues: [{ path: ['n'], message: expect.stringContaining('expected number') }],
      message: expect.stringMatching(
        /^Invalid data for Inngest event "test\/ping": n: .*expected number/,
      ),
    });
    // An eventType().create() of an event not passed as `events`: the SDK's message.
    const other = eventType('other/thing', { schema: z.object({ a: z.number() }) });

    await expect(
      inngest.send(other.create({ a: 'x' } as unknown as { a: number })),
    ).rejects.toBeInstanceOf(InngestEventValidationError);
    // Rejected before anything reached Inngest.
    await Bun.sleep(10);
    expect(hits).toHaveLength(0);
  });

  test('validationErrors() maps a refused send to a 400 with the issues', async () => {
    @Controller('/orders')
    class OrdersController {
      private readonly inngest = inject(Inngest);
      @Post('/')
      async place() {
        await this.inngest.send({
          name: 'shop/order.placed',
          data: { orderId: 'o1', total: 'free' } as unknown as { orderId: string; total: number },
        });

        return { ok: true };
      }
    }
    @Module({
      imports: [InngestModule.forRoot({ id: 'test-app', ...devClient, events: inngestEvents })],
      controllers: [OrdersController],
    })
    class Http {}
    const app = await Bunavel.create(Http);

    apps.push(app);
    app.mapErrors(validationErrors());
    await app.init();
    const res = await app.handle('/orders', { method: 'POST' });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      message: 'Validation failed',
      issues: [{ path: 'total', message: expect.stringContaining('expected number') }],
    });
  });
});

describe('forwarding in-process events (the README recipe)', () => {
  type PlacedOrder = { id: string; total: number };

  // The recipe, as in the README.
  class ForwardOrders {
    private readonly inngest = inject(Inngest);

    @OnEvent('order.placed', { suppressErrors: false })
    async forward(order: PlacedOrder) {
      await this.inngest.send({
        name: 'shop/order.placed',
        data: { orderId: order.id, total: order.total },
      });
    }
  }

  @Module({
    imports: [
      EventsModule.forRoot(),
      InngestModule.forRoot({ id: 'test-app', ...devClient, events: inngestEvents }),
    ],
    providers: [ForwardOrders],
  })
  class Forwarding {}

  test('an emit becomes an Inngest event; emitAsync() surfaces a failed send', async () => {
    const app = await boot(Forwarding);
    const events = app.get(EventEmitter);

    events.emit('order.placed', { id: 'o_9', total: 12 } satisfies PlacedOrder);
    await events.idle();
    expect(hits.filter((h) => h.path.startsWith('/e/')).map((h) => h.body)).toMatchObject([
      [{ name: 'shop/order.placed', data: { orderId: 'o_9', total: 12 } }],
    ]);

    // Invalid data is refused by the event's schema before anything is sent.
    hits.length = 0;
    await expect(
      events.emitAsync('order.placed', { id: 'o_10', total: 'free' } as unknown as PlacedOrder),
    ).rejects.toThrow(/expected number/);
    expect(hits.filter((h) => h.path.startsWith('/e/'))).toHaveLength(0);
  });
});

describe('boot errors', () => {
  test('request-scoped and transient classes are refused', async () => {
    class Scoped {
      readonly req = inject(REQUEST);
      @InngestFunction({ id: 'scoped', triggers: [ping] })
      run() {}
    }
    @Module({ imports: [InngestModule.forRoot({ id: 'x', ...devClient })], providers: [Scoped] })
    class A {}
    await expect(boot(A)).rejects.toThrow(
      "@InngestFunction('scoped') on Scoped.run, but Scoped is request-scoped",
    );

    @Injectable({ scope: Scope.TRANSIENT })
    class Transient {
      @InngestFunction({ id: 'transient' })
      run() {}
    }
    @Module({ imports: [InngestModule.forRoot({ id: 'x', ...devClient })], providers: [Transient] })
    class B {}
    await expect(boot(B)).rejects.toThrow('but Transient is transient');
  });

  test('duplicate ids are refused, across decorated methods and plain functions', async () => {
    class One {
      @InngestFunction({ id: 'same' })
      a() {}
    }
    class Two {
      @InngestFunction({ id: 'same' })
      b() {}
    }
    @Module({ imports: [InngestModule.forRoot({ id: 'x', ...devClient })], providers: [One, Two] })
    class A {}
    await expect(boot(A)).rejects.toThrow('Duplicate Inngest function id "same": One.a and Two.b');

    const plain = legacyClient.createFunction({ id: 'same' }, () => null);

    @Module({
      imports: [InngestModule.forRoot({ id: 'x', ...devClient, functions: [plain] })],
      providers: [One],
    })
    class B {}
    await expect(boot(B)).rejects.toThrow(
      'Duplicate Inngest function id "same": functions[0] and One.a',
    );
  });

  test('a re-decorated override replaces the inherited function; a shared base method is a duplicate', async () => {
    abstract class Base {
      @InngestFunction({ id: 'base' })
      async run(): Promise<string> {
        return 'base';
      }
    }
    class Sub extends Base {
      @InngestFunction({ id: 'sub' })
      override async run() {
        return 'sub';
      }
    }
    class Other extends Base {}
    @Module({ imports: [InngestModule.forRoot({ id: 'x', ...devClient })], providers: [Sub] })
    class A {}
    const app = await boot(A);

    expect(
      app
        .get(InngestRegistry)
        .list()
        .map((f) => f.opts.id),
    ).toEqual(['sub']);

    @Module({
      imports: [InngestModule.forRoot({ id: 'x', ...devClient })],
      providers: [Other, Sub],
    })
    class B {}
    await expect(boot(B)).resolves.toBeDefined();
    class Other2 extends Base {}
    @Module({
      imports: [InngestModule.forRoot({ id: 'x', ...devClient })],
      providers: [Other, Other2],
    })
    class C {}
    await expect(boot(C)).rejects.toThrow(
      'Duplicate Inngest function id "base": Other.run and Other2.run',
    );
  });

  test('stacked decorators on one method register both functions', async () => {
    class Stacked {
      @InngestFunction({ id: 'first', triggers: [ping] })
      @InngestFunction({ id: 'second', triggers: [ping] })
      run() {}
    }
    @Module({ imports: [InngestModule.forRoot({ id: 'x', ...devClient })], providers: [Stacked] })
    class A {}
    const app = await boot(A);

    expect(
      app
        .get(InngestRegistry)
        .list()
        .map((f) => f.opts.id)
        .sort(),
    ).toEqual(['first', 'second']);
  });

  test('values without a constructor (a module namespace) are skipped', async () => {
    @Module({
      imports: [InngestModule.forRoot({ id: 'x', ...devClient })],
      providers: [
        { provide: new InjectionToken('NS'), useValue: Object.create(null) },
        Pricing,
        Orders,
      ],
    })
    class A {}
    const app = await boot(A);

    expect(app.get(InngestRegistry).list()).toHaveLength(2);
  });

  test('bad options and bad decorator use fail early', async () => {
    @Module({ imports: [InngestModule.forRoot({ id: '' })] })
    class NoId {}
    await expect(boot(NoId)).rejects.toThrow('`id`');

    @Module({
      imports: [InngestModule.forRoot({ id: 'x', ...devClient, functions: [undefined as never] })],
    })
    class NotAFunction {}
    await expect(boot(NotAFunction)).rejects.toThrow('functions[0] is not an Inngest function');

    expect(() => InngestFunction({ id: '' })).toThrow('non-empty string');
    expect(() => {
      class S {
        @InngestFunction({ id: 'static' })
        static run() {}
      }

      return S;
    }).toThrow('public instance method');
  });
});

// ---- type checks (bun run typecheck enforces the @ts-expect-error lines) ----

export function typeChecks(inngest: Inngest) {
  void inngest.send({ name: 'test/ping', data: { n: 1 } });
  void inngest.send([
    { name: 'shop/order.approved', data: { orderId: 'o', by: 'me' } },
    approved.create({ orderId: 'o', by: 'me' }),
  ]);
  // eventType().create() is typed by its own event type, registered or not.
  void inngest.send(
    eventType('other/thing', { schema: staticSchema<{ a: 1 }>() }).create({ a: 1 }),
  );
  // @ts-expect-error unregistered event name
  void inngest.send({ name: 'test/pong', data: {} });
  // @ts-expect-error wrong data type for a registered event
  void inngest.send({ name: 'test/ping', data: { n: '1' } });
  // An event without a schema needs no data.
  void inngest.send({ name: 'test/bare' });
  void inngest.send({ name: 'test/bare', data: { any: 1 } });
  // @ts-expect-error missing data field
  void inngest.send({ name: 'shop/order.placed', data: { orderId: 'o' } });

  class Typed {
    @InngestFunction({ id: 'a', triggers: [ping] })
    a({ event }: InngestContext<[typeof ping]>) {
      const n: number = event.data.n;

      // @ts-expect-error not in the schema
      void event.data.missing;

      return n;
    }

    // A string trigger for a registered event is typed like its eventType().
    @InngestFunction({
      id: 'b',
      triggers: { event: 'shop/order.placed', if: 'event.data.total > 10' },
    })
    b({ event }: InngestContext<{ event: 'shop/order.placed' }>) {
      const id: string = event.data.orderId;

      return id;
    }

    @InngestFunction({ id: 'c', triggers: [ping, approved] })
    async c({ event, step }: InngestContext<[typeof ping, typeof approved]>) {
      if (event.is(approved)) {
        const by: string = event.data.by;

        void by;
      }

      const got = await step.waitForEvent('wait', { event: approved, timeout: '1h' });

      return got?.data.by;
    }

    // @ts-expect-error the handler's context doesn't match the triggers
    @InngestFunction({ id: 'd', triggers: [ping] })
    d(_ctx: InngestContext<[typeof orderPlaced]>) {}

    // No argument at all is fine.
    @InngestFunction({
      id: 'e',
      triggers: [cron('* * * * *')],
      concurrency: 1,
      debounce: { period: '5s' },
    })
    e() {}
  }

  return Typed;
}
