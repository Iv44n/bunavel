import { afterEach, describe, expect, test } from 'bun:test';
import type { BunRequest, Server } from 'bun';
import {
  Bunavel,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Post,
  REQUEST,
  Scope,
  UseGuards,
  UseInterceptors,
  inject,
  type Application,
  type CanActivate,
  type Context,
  type Ctx,
  type Interceptor,
} from 'bunavel';
import { EventEmitter, EventsModule } from 'bunavel/events';
import { Process, Processor, type Job } from 'bunavel/queue';
import {
  Bulkhead,
  CircuitBreaker,
  CircuitOpenError,
  currentAttempt,
  Fallback,
  Resilience,
  ResilienceModule,
  ResilienceService,
  Retry,
  Timeout,
  TimeoutError,
  type ResilienceEvent,
  type ResilienceModuleOptions,
} from 'bunavel/resilience';
import { SubscribeMessage, WebSocketGateway, type WsCtx } from 'bunavel/ws';
import { listenLocal } from './fixtures/listen';

const fast = { delay: 1, jitter: 'none' } as const;
const quiet: ResilienceModuleOptions = { logger: false };

const apps: Application[] = [];

async function start(root: Parameters<typeof Bunavel.create>[0]): Promise<Application> {
  const app = await Bunavel.create(root);

  apps.push(app);
  await app.init();

  return app;
}

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

const stubServer = { requestIP: () => null, timeout: () => {} } as unknown as Server<unknown>;

/** Calls a compiled route directly, to see whether it answers synchronously. */
function callRoute(app: Application, path: string): Response | Promise<Response | undefined> {
  const req = new Request(`http://localhost${path}`) as BunRequest;

  Object.defineProperty(req, 'params', { value: {} });

  return app.routes()[path]!.GET!(req, stubServer) as Response | Promise<Response | undefined>;
}

describe('route handlers', () => {
  test('retries GET, HEAD and OPTIONS; POST only with idempotent: true', async () => {
    const calls: Record<string, number> = {};

    const flaky = (name: string) => {
      calls[name] = (calls[name] ?? 0) + 1;

      if (calls[name]! < 3) throw new Error(`flaky ${name}`);

      return { name, calls: calls[name] };
    };

    @Controller('/r')
    class R {
      @Get('/get')
      @Retry({ attempts: 3, backoff: fast })
      async get() {
        return flaky('get');
      }
      @Post('/post')
      @Retry({ attempts: 3, backoff: fast })
      async post() {
        return flaky('post');
      }
      @Post('/idem')
      @Retry({ attempts: 3, backoff: fast, idempotent: true })
      async idem() {
        return flaky('idem');
      }
    }
    @Module({ imports: [ResilienceModule.forRoot(quiet)], controllers: [R] })
    class M {}
    const app = await start(M);
    const errors: unknown[] = [];

    app.onUnhandledError = (e) => errors.push(e);

    expect(await (await app.handle('/r/get')).json()).toEqual({ name: 'get', calls: 3 });
    expect((await app.handle('/r/post', { method: 'POST' })).status).toBe(500);
    expect(calls.post).toBe(1);
    expect(await (await app.handle('/r/idem', { method: 'POST' })).json()).toEqual({
      name: 'idem',
      calls: 3,
    });
    calls.get = 0;
    expect((await app.handle('/r/get', { method: 'HEAD' })).status).toBe(200);
    expect(calls.get).toBe(3);
    expect(errors).toHaveLength(1);
  });

  test('maps errors: 504 for timeouts, 503 with Retry-After for open breakers and rate limits, 503 for full bulkheads', async () => {
    @Controller('/e')
    class E {
      @Get('/slow')
      @Timeout(10)
      async slow() {
        await Bun.sleep(200);
      }
      @Get('/open')
      @CircuitBreaker({ name: 'down', openDuration: '30s' })
      async open() {
        return 'never';
      }
      @Get('/busy')
      @Bulkhead({ maxConcurrent: 1 })
      async busy() {
        await Bun.sleep(30);

        return 'done';
      }
      @Get('/limited')
      @Resilience('api')
      async limited() {
        return 'ok';
      }
      @Get('/missing')
      @Retry({ backoff: fast })
      async missing(): Promise<never> {
        throw new NotFoundException('no such thing');
      }
    }
    @Module({
      imports: [
        ResilienceModule.forRoot({
          ...quiet,
          presets: { api: { outboundRateLimit: { limit: 1, interval: '10s' } } },
        }),
      ],
      controllers: [E],
    })
    class M {}
    const app = await start(M);

    const slow = await app.handle('/e/slow');

    expect(slow.status).toBe(504);
    expect(await slow.json()).toEqual({
      statusCode: 504,
      message: 'Gateway Timeout',
      code: 'TIMEOUT',
    });

    await app.get(ResilienceService).circuitBreaker('down').trip();
    const open = await app.handle('/e/open');

    expect(open.status).toBe(503);
    expect(open.headers.get('retry-after')).toBe('30');
    expect(await open.json()).toMatchObject({ code: 'CIRCUIT_OPEN' });

    const first = app.handle('/e/busy');

    await Bun.sleep(5);
    const busy = await app.handle('/e/busy');

    expect(busy.status).toBe(503);
    expect(busy.headers.get('retry-after')).toBeNull();
    expect(await busy.json()).toMatchObject({ code: 'BULKHEAD_FULL' });
    expect((await first).status).toBe(200);

    expect((await app.handle('/e/limited')).status).toBe(200);
    const limited = await app.handle('/e/limited');

    expect(limited.status).toBe(503);
    expect(limited.headers.get('retry-after')).toBe('10');
    expect(await limited.json()).toMatchObject({ code: 'RATE_LIMITED' });

    // HttpExceptions pass through untouched (and a 404 isn't retried).
    expect((await app.handle('/e/missing')).status).toBe(404);
  });

  test('mapErrors: false leaves resilience errors to filters and the 500', async () => {
    @Controller('/n')
    class N {
      @Get('/')
      @Timeout(5)
      async slow() {
        await Bun.sleep(100);
      }
    }
    @Module({
      imports: [ResilienceModule.forRoot({ ...quiet, mapErrors: false })],
      controllers: [N],
    })
    class M {}
    const app = await start(M);
    const errors: unknown[] = [];

    app.onUnhandledError = (e) => errors.push(e);
    expect((await app.handle('/n')).status).toBe(500);
    expect(errors[0]).toBeInstanceOf(TimeoutError);
  });

  test('guards and interceptors run once per request; only the handler is retried', async () => {
    const counts = { guard: 0, interceptor: 0, handler: 0 };

    class CountGuard implements CanActivate {
      canActivate() {
        counts.guard++;

        return true;
      }
    }
    class CountInterceptor implements Interceptor {
      async intercept(_ctx: Context, next: () => Promise<unknown>) {
        counts.interceptor++;

        return next();
      }
    }
    @Controller('/once')
    @UseGuards(CountGuard)
    @UseInterceptors(CountInterceptor)
    class Once {
      @Get('/')
      @Retry({ attempts: 4, backoff: fast })
      @Timeout('1s')
      @CircuitBreaker({ minimumCalls: 100, slidingWindow: { type: 'time', size: '1m' } })
      async get(ctx: Ctx<'/'>) {
        counts.handler++;

        if (counts.handler < 4) throw new Error('again');

        return { attempt: currentAttempt().attempt, aborted: ctx.signal.aborted };
      }
    }
    @Module({ imports: [ResilienceModule.forRoot(quiet)], controllers: [Once] })
    class M {}
    const app = await start(M);

    expect(await (await app.handle('/once')).json()).toEqual({ attempt: 4, aborted: false });
    expect(counts).toEqual({ guard: 1, interceptor: 1, handler: 4 });
  });

  test('sync routes stay promise-free; decorated ones become async', async () => {
    @Controller('/s')
    class S {
      @Get('/plain')
      plain() {
        return 'sync';
      }
      @Get('/resilient')
      @Retry()
      async resilient() {
        return 'async';
      }
    }
    @Module({ imports: [ResilienceModule.forRoot(quiet)], controllers: [S] })
    class M {}
    const app = await start(M);
    const plain = callRoute(app, '/s/plain');

    expect(plain).toBeInstanceOf(Response);
    expect(await (plain as Response).text()).toBe('sync');
    const resilient = callRoute(app, '/s/resilient');

    expect(resilient).toBeInstanceOf(Promise);
    expect(await ((await resilient) as Response).text()).toBe('async');
  });

  test('class-level decorators apply to every route; a method can turn a stage off', async () => {
    let n = 0;

    @Controller('/cls')
    @Retry({ attempts: 2, backoff: fast })
    @Timeout(10)
    class Cls {
      @Get('/a')
      async a() {
        if (++n === 1) throw new Error('once');

        return n;
      }
      @Get('/b')
      @Timeout(false)
      async b() {
        await Bun.sleep(30);

        return 'no timeout';
      }
      @Get('/c')
      async c() {
        await Bun.sleep(30);
      }
    }
    @Module({ imports: [ResilienceModule.forRoot(quiet)], controllers: [Cls] })
    class M {}
    const app = await start(M);

    expect(await (await app.handle('/cls/a')).json()).toBe(2);
    expect(await (await app.handle('/cls/b')).text()).toBe('no timeout');
    expect((await app.handle('/cls/c')).status).toBe(504);
  });

  test('a request-scoped controller works the same', async () => {
    let n = 0;

    @Controller('/scoped')
    @Injectable({ scope: Scope.REQUEST })
    class Scoped {
      readonly req = inject(REQUEST);
      @Get('/')
      @Retry({ attempts: 3, backoff: fast })
      async get() {
        if (++n < 3) throw new Error('again');

        return new URL(this.req.req.url).pathname;
      }
    }
    @Module({ imports: [ResilienceModule.forRoot(quiet)], controllers: [Scoped] })
    class M {}
    const app = await start(M);

    expect(await (await app.handle('/scoped')).text()).toBe('/scoped');
    expect(n).toBe(3);
  });
});

describe('presets', () => {
  test('preset state is shared between handlers; a decorator wins for its own stage', async () => {
    let flakyCalls = 0;

    @Controller('/p')
    @Resilience('carrier')
    class P {
      @Get('/a')
      async a() {
        return 'a';
      }
      @Get('/b')
      async b() {
        return 'b';
      }
      @Get('/own')
      @CircuitBreaker({ minimumCalls: 50, slidingWindow: { type: 'count', size: 50 } })
      async own() {
        return 'own breaker';
      }
      @Get('/flaky')
      @Retry({ attempts: 2, backoff: fast })
      async flaky() {
        if (++flakyCalls === 1) throw new Error('x');

        return flakyCalls;
      }
      @Post('/post')
      async post() {
        flakyCalls++;
        throw new Error('post failed');
      }
    }
    @Module({
      imports: [
        ResilienceModule.forRoot({
          ...quiet,
          presets: {
            carrier: {
              retry: { attempts: 5, backoff: fast },
              circuitBreaker: { minimumCalls: 1000, slidingWindow: { type: 'count', size: 1000 } },
            },
          },
        }),
      ],
      controllers: [P],
    })
    class M {}
    const app = await start(M);

    app.onUnhandledError = () => {};

    const svc = app.get(ResilienceService);

    await svc.circuitBreaker('carrier').trip();
    expect((await app.handle('/p/a')).status).toBe(503);
    expect((await app.handle('/p/b')).status).toBe(503);
    expect(await (await app.handle('/p/own')).text()).toBe('own breaker');
    expect(svc.circuitBreaker('P.own').config.minimumCalls).toBe(50);
    await svc.circuitBreaker('carrier').reset();
    // The method's @Retry replaces the preset's (2 attempts, not 5).
    expect(await (await app.handle('/p/flaky')).json()).toBe(2);
    // The preset's retry is skipped on POST.
    flakyCalls = 0;
    expect((await app.handle('/p/post', { method: 'POST' })).status).toBe(500);
    expect(flakyCalls).toBe(1);
  });

  test('an unknown preset or fallback method fails boot', async () => {
    class Unknown {
      @Resilience('nope')
      async run() {}
    }
    @Module({ imports: [ResilienceModule.forRoot(quiet)], providers: [Unknown] })
    class M1 {}
    await expect(Bunavel.create(M1)).rejects.toThrow(
      "Unknown resilience preset 'nope' (no presets are configured), used by Unknown.run",
    );

    class NoFallback {
      // @ts-expect-error the fallback method must exist on the class
      @Fallback('missing')
      async run() {}
    }
    @Module({ imports: [ResilienceModule.forRoot(quiet)], providers: [NoFallback] })
    class M2 {}
    await expect(Bunavel.create(M2)).rejects.toThrow('NoFallback has no method missing');
  });

  test('forRootAsync builds options from DI', async () => {
    class Settings {
      readonly attempts = 4;
    }
    @Module({ providers: [Settings], exports: [Settings] })
    class SettingsModule {}
    let n = 0;

    class Svc {
      @Resilience('db')
      async query() {
        if (++n < 4) throw new Error('retry me');

        return n;
      }
    }
    @Module({
      imports: [
        ResilienceModule.forRootAsync({
          imports: [SettingsModule],
          inject: [Settings],
          useFactory: async (s: Settings) => ({
            ...quiet,
            presets: { db: { retry: { attempts: s.attempts, backoff: fast } } },
          }),
        }),
      ],
      providers: [Svc],
    })
    class M {}
    const app = await start(M);

    expect(await app.get(Svc).query()).toBe(4);
  });
});

describe('plain providers', () => {
  test('any provider method: retry, timeout and the caller signal slot', async () => {
    class Rates {
      calls = 0;
      @Retry({ attempts: 3, backoff: fast })
      @Timeout(20)
      async fetch(currency: string, signal?: AbortSignal) {
        this.calls++;
        const attempt = currentAttempt();

        // The method's own signal parameter receives the attempt's signal.
        if (signal) expect(signal).toBe(attempt.signal);

        if (attempt.attempt < 3)
          return new Promise<never>((_, reject) =>
            attempt.signal.addEventListener('abort', () => reject(attempt.signal.reason)),
          );

        return `${currency}:${attempt.attempt}`;
      }
    }
    @Module({ imports: [ResilienceModule.forRoot(quiet)], providers: [Rates] })
    class M {}
    const app = await start(M);
    const rates = app.get(Rates);

    expect(await rates.fetch('EUR')).toBe('EUR:3');
    const caller = new AbortController();

    expect(await rates.fetch('USD', caller.signal)).toBe('USD:3');
    // Aborting the caller's signal stops the call and its retries.
    rates.calls = 0;
    const p = rates.fetch('GBP', caller.signal);

    caller.abort(new Error('caller gave up'));
    await expect(p).rejects.toThrow('caller gave up');
    expect(rates.calls).toBe(1);
  });

  test('fallback to a method with the same arguments; handleIf filters', async () => {
    class Catalog {
      @Fallback('cached', { handleIf: (e) => (e as Error).message !== 'fatal' })
      @Retry({ attempts: 2, backoff: fast })
      async find(id: string, fatal = false): Promise<string> {
        throw new Error(fatal ? 'fatal' : 'down');
      }
      cached(error: unknown, id: string) {
        return `cached ${id} (${(error as Error).message})`;
      }
    }
    @Module({ imports: [ResilienceModule.forRoot(quiet)], providers: [Catalog] })
    class M {}
    const app = await start(M);
    const events: ResilienceEvent[] = [];

    app.get(ResilienceService).onEvent((e) => events.push(e));
    expect(await app.get(Catalog).find('42')).toBe('cached 42 (down)');
    await expect(app.get(Catalog).find('42', true)).rejects.toThrow('fatal');
    expect(events.map((e) => e.type)).toEqual(['retry', 'fallback', 'retry']);
    expect(events[1]).toMatchObject({ source: 'Catalog.find' });
  });

  test('fallback functions, private methods, and calls outside DI', async () => {
    class Tool {
      @Fallback((_error: unknown, n: number) => n * 10)
      async boom(n: number): Promise<number> {
        throw new Error(String(n));
      }
      @Retry({ attempts: 2, backoff: fast })
      async #secret() {
        if (currentAttempt().attempt === 1) throw new Error('first');

        return 'second';
      }
      reveal() {
        return this.#secret();
      }
    }
    const tool = new Tool(); // no container: decorators use standalone defaults

    expect(await tool.boom(4)).toBe(40);
    expect(await tool.reveal()).toBe('second');
  });

  test('instances in two apps keep separate breaker state', async () => {
    class Dep {
      @CircuitBreaker({ name: 'dep', minimumCalls: 1 })
      async call() {
        throw new Error('down');
      }
    }
    @Module({ imports: [ResilienceModule.forRoot(quiet)], providers: [Dep] })
    class M {}
    const one = await start(M);
    const two = await start(M);

    await expect(one.get(Dep).call()).rejects.toThrow('down');
    await expect(one.get(Dep).call()).rejects.toBeInstanceOf(CircuitOpenError);
    // The other app's breaker is still closed.
    await expect(two.get(Dep).call()).rejects.toThrow('down');
  });
});

describe('inheritance and stacking', () => {
  test('subclasses inherit decorated methods; class layers merge; overrides replace', async () => {
    const log: string[] = [];

    @Controller('/base')
    @Retry({ attempts: 2, backoff: fast })
    class BaseCtl {
      @Get('/x')
      async x(): Promise<string> {
        log.push('base.x');

        if (log.filter((l) => l === 'base.x').length === 1) throw new Error('first');

        return 'base';
      }
    }
    @Controller('/sub')
    @Timeout(10)
    class SubCtl extends BaseCtl {}

    class Svc {
      @Retry({ attempts: 3, backoff: fast })
      async op(): Promise<string> {
        log.push('parent');
        throw new Error('parent fails');
      }
    }
    class Plain extends Svc {
      override async op() {
        log.push('override');

        return 'no policies';
      }
    }
    class Redecorated extends Svc {
      @Timeout(5)
      override async op(): Promise<string> {
        log.push('redecorated');
        await Bun.sleep(50);

        return 'slow';
      }
    }
    class CallsSuper extends Svc {
      override async op() {
        log.push('child');

        return super.op();
      }
    }
    @Module({
      imports: [ResilienceModule.forRoot(quiet)],
      controllers: [SubCtl],
      providers: [Plain, Redecorated, CallsSuper],
    })
    class M {}
    const app = await start(M);

    // Inherited route: the base's class-level retry plus the subclass's timeout.
    expect(await (await app.handle('/sub/x')).text()).toBe('base');

    log.length = 0;
    expect(await app.get(Plain).op()).toBe('no policies');
    expect(log).toEqual(['override']);

    log.length = 0;
    await expect(app.get(Redecorated).op()).rejects.toBeInstanceOf(TimeoutError);
    expect(log).toEqual(['redecorated']); // its own decorators only: no inherited retry

    log.length = 0;
    await expect(app.get(CallsSuper).op()).rejects.toThrow('parent fails');
    expect(log).toEqual(['child', 'parent', 'parent', 'parent']);
  });

  test('misuse fails at definition', () => {
    expect(() => {
      class Twice {
        @Retry()
        @Retry()
        async run() {}
      }
      void Twice;
    }).toThrow('@Retry is applied twice to run');
    expect(() => {
      class Static {
        @Timeout(10)
        static async run() {}
      }
      void Static;
    }).toThrow("can't be used on static method run");
    expect(() => {
      @Retry()
      class NoHandlers {
        async run() {}
      }
      void NoHandlers;
    }).toThrow('it has no route, @SubscribeMessage or @Process handler');
    expect(() => Retry({ attempts: 0 })).toThrow('@Retry.attempts');
    expect(() => Timeout('soon' as never)).toThrow('@Timeout');
    expect(() => CircuitBreaker({ failureRateThreshold: 150 })).toThrow('failureRateThreshold');
    expect(() => Bulkhead({ maxConcurrent: 0 })).toThrow('maxConcurrent');
  });
});

describe('gateways and queue processors', () => {
  test('gateway handlers: decorator retry applies, preset retry does not, errors become exception events', async () => {
    let n = 0;

    @WebSocketGateway('/rws', { origin: '*' })
    @Resilience('svc')
    class Gw {
      @SubscribeMessage('flaky')
      @Retry({ attempts: 3, backoff: fast })
      async flaky(_ctx: WsCtx) {
        if (++n < 3) throw new Error('again');

        return { n };
      }
      @SubscribeMessage('once')
      async once(_ctx: WsCtx): Promise<never> {
        n++;
        throw new Error('preset retry skipped');
      }
      @SubscribeMessage('slow')
      @Timeout(10)
      async slow(_ctx: WsCtx) {
        await Bun.sleep(100);
      }
    }
    @Module({
      imports: [
        ResilienceModule.forRoot({
          ...quiet,
          presets: { svc: { retry: { attempts: 5, backoff: fast } } },
        }),
      ],
      providers: [Gw],
    })
    class M {}
    const app = await Bunavel.create(M);

    apps.push(app);
    const server = await listenLocal(app);
    const url = new URL('/rws', server.url);

    url.protocol = 'ws:';
    const ws = new WebSocket(url);
    const inbox: Array<{ event: string; data: unknown }> = [];
    const waiters: Array<() => void> = [];

    ws.onmessage = (e) => {
      inbox.push(JSON.parse(String(e.data)));
      waiters.shift()?.();
    };

    await new Promise((r) => (ws.onopen = r));

    const next = async () => {
      if (!inbox.length) await new Promise<void>((r) => waiters.push(r));

      return inbox.shift()!;
    };

    const original = console.error;

    console.error = () => {};

    try {
      ws.send(JSON.stringify({ event: 'flaky' }));
      expect(await next()).toEqual({ event: 'flaky', data: { n: 3 } });
      n = 0;
      ws.send(JSON.stringify({ event: 'once' }));
      expect((await next()).event).toBe('exception');
      expect(n).toBe(1);
      ws.send(JSON.stringify({ event: 'slow' }));
      expect(await next()).toEqual({
        event: 'exception',
        data: { status: 'error', statusCode: 504, code: 'TIMEOUT', message: 'Gateway Timeout' },
      });
    } finally {
      console.error = original;
      ws.close();
    }
  });

  test('queue handlers: preset retry skipped, @Retry applies, the job signal slot gets the attempt signal', async () => {
    let n = 0;
    const signals: AbortSignal[] = [];

    @Processor('audio')
    @Resilience('jobs')
    class Audio {
      @Process('transcode')
      @Retry({ attempts: 2, backoff: fast })
      @Timeout(10)
      async transcode(_job: Job, _token?: string, signal?: AbortSignal) {
        signals.push(signal!);

        if (++n === 1) return new Promise<never>(() => {});

        return 'encoded';
      }
      @Process('thumbnail')
      async thumbnail(_job: Job): Promise<never> {
        n++;
        throw new Error('no preset retries in jobs');
      }
    }
    @Module({
      imports: [
        ResilienceModule.forRoot({
          ...quiet,
          presets: { jobs: { retry: { attempts: 5, backoff: fast } } },
        }),
      ],
      providers: [Audio],
    })
    class M {}
    const app = await start(M);
    const job = { name: 'transcode', data: {} } as Job;
    const jobSignal = new AbortController().signal;

    // Called the way the worker calls it: (job, token, signal).
    expect(await app.get(Audio).transcode(job, 'token', jobSignal)).toBe('encoded');
    expect(signals).toHaveLength(2);
    expect(signals[0]).not.toBe(jobSignal);
    expect(signals[0]!.aborted).toBe(true);
    expect(signals[0]!.reason).toBeInstanceOf(TimeoutError);
    n = 0;
    await expect(app.get(Audio).thumbnail(job)).rejects.toThrow('no preset retries');
    expect(n).toBe(1);
  });
});

describe('review fixes', () => {
  test('an override calling a decorated super gets its own stages (a 1-slot bulkhead does not deadlock)', async () => {
    class Base {
      @Bulkhead({ maxConcurrent: 1 })
      async run() {
        return 'base';
      }
    }
    class Sub extends Base {
      @Bulkhead({ maxConcurrent: 1 })
      override async run() {
        return `sub+${await super.run()}`;
      }
    }
    @Module({ imports: [ResilienceModule.forRoot(quiet)], providers: [Sub, Base] })
    class M {}
    const app = await start(M);

    expect(await app.get(Sub).run()).toBe('sub+base');
    expect(await app.get(Base).run()).toBe('base');
    expect(
      app
        .get(ResilienceService)
        .bulkheads()
        .map((b) => b.name)
        .sort(),
    ).toEqual(['Base.run', 'Sub.run']);
    // Outside DI too.
    expect(await new Sub().run()).toBe('sub+base');
  });

  test('two classes with the same name get separate state', async () => {
    const make = (n: number) => {
      class Client {
        @Bulkhead({ maxConcurrent: n })
        async get() {
          return n;
        }
      }

      return Client;
    };

    const A = make(1);
    const B = make(2);

    @Module({ imports: [ResilienceModule.forRoot(quiet)], providers: [A, B] })
    class M {}
    const app = await start(M);

    expect([await app.get(A).get(), await app.get(B).get()]).toEqual([1, 2]);
    expect(
      app
        .get(ResilienceService)
        .bulkheads()
        .map((b) => b.name)
        .sort(),
    ).toEqual(['Client#2.get', 'Client.get']);
  });

  test("class-level decorators reach a subclass's new and overriding handlers", async () => {
    @Controller('/lb')
    @Timeout(10)
    class LayerBase {
      @Get('/x')
      async x() {
        await Bun.sleep(50);
      }
    }
    @Controller('/ls')
    class LayerSub extends LayerBase {
      // Inherits the base's route; overridden without decorators.
      override async x() {
        await Bun.sleep(50);
      }
      @Get('/y')
      async y() {
        await Bun.sleep(50);
      }
    }
    @Module({ imports: [ResilienceModule.forRoot(quiet)], controllers: [LayerBase, LayerSub] })
    class M {}
    const app = await start(M);

    expect((await app.handle('/lb/x')).status).toBe(504);
    expect((await app.handle('/ls/x')).status).toBe(504);
    expect((await app.handle('/ls/y')).status).toBe(504);
  });

  test('a retried handler that read ctx.req directly keeps its own error; ctx.readBody() is retried', async () => {
    const warnings: string[] = [];
    let raw = 0;
    let cached = 0;

    @Controller('/body')
    class BodyCtl {
      @Post('/raw')
      @Retry({ attempts: 3, backoff: fast, idempotent: true })
      async raw(ctx: Ctx<'/raw'>) {
        await ctx.req.json();
        raw++;
        throw new Error('upstream down');
      }
      @Post('/cached')
      @Retry({ attempts: 3, backoff: fast, idempotent: true })
      async cached(ctx: Ctx<'/cached'>) {
        const body = await ctx.readBody();

        if (++cached < 3) throw new Error('again');

        return body;
      }
    }
    @Module({
      imports: [
        ResilienceModule.forRoot({ logger: { log: () => {}, warn: (m) => warnings.push(m) } }),
      ],
      controllers: [BodyCtl],
    })
    class M {}
    const app = await start(M);
    const errors: unknown[] = [];

    app.onUnhandledError = (e) => errors.push(e);
    const init = (body: unknown) => ({
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    });

    expect((await app.handle('/body/raw', init({ a: 1 }))).status).toBe(500);
    expect(raw).toBe(1);
    expect((errors[0] as Error).message).toBe('upstream down');
    expect(warnings).toEqual([
      "BodyCtl.raw read the request body from ctx.req, so it can't be retried: read it with ctx.readBody() or ctx.formData()",
    ]);
    expect(await (await app.handle('/body/cached', init({ b: 2 }))).json()).toEqual({ b: 2 });
    expect(cached).toBe(3);
  });

  test('a guard that read ctx.req does not stop the retry or blame the handler', async () => {
    const warnings: string[] = [];
    let runs = 0;

    class Signature implements CanActivate {
      async canActivate(ctx: Context) {
        return (await ctx.req.text()) === 'payload';
      }
    }
    @Controller('/hook')
    class Hook {
      @Post('/')
      @UseGuards(Signature)
      @Retry({ attempts: 3, backoff: fast, idempotent: true })
      async hook() {
        if (++runs < 3) throw new Error('upstream');

        return { runs };
      }
    }
    @Module({
      imports: [
        ResilienceModule.forRoot({ logger: { log: () => {}, warn: (m) => warnings.push(m) } }),
      ],
      controllers: [Hook],
    })
    class M {}
    const app = await start(M);
    const res = await app.handle('/hook', { method: 'POST', body: 'payload' });

    expect(await res.json()).toEqual({ runs: 3 });
    expect(warnings).toEqual([]);
  });

  test('a class-level layer applies once when an override calls super', async () => {
    let runs = 0;

    @Retry({ attempts: 3, backoff: fast })
    @CircuitBreaker({ minimumCalls: 100, slidingWindow: { type: 'count', size: 100 } })
    @Controller('/nb')
    class NestBase {
      @Get('/x')
      async x(_ctx: Ctx<'/x'>): Promise<string> {
        runs++;
        throw new Error('down');
      }
    }
    @Controller('/ns')
    class NestSub extends NestBase {
      override async x(ctx: Ctx<'/x'>) {
        // Called before any await: recognised as nested (3 runs, not 9).
        return super.x(ctx);
      }
    }
    @Module({ imports: [ResilienceModule.forRoot(quiet)], controllers: [NestBase, NestSub] })
    class M {}
    const app = await start(M);

    app.onUnhandledError = () => {};

    await app.handle('/nb/x');
    expect(runs).toBe(3);
    runs = 0;
    await app.handle('/ns/x');
    expect(runs).toBe(3);
    const stats = Object.fromEntries(
      await Promise.all(
        app
          .get(ResilienceService)
          .circuitBreakers()
          .map(async (b) => [b.name, (await b.stats()).calls] as const),
      ),
    );

    // Each attempt recorded once, by the outer (NestSub) wrapper only.
    expect(stats).toEqual({ 'NestBase.x': 3, 'NestSub.x': 3 });
  });

  test('concurrent calls sharing one job object each get their full retries and timeout', async () => {
    const runs: Record<string, number> = {};

    @Processor('shared')
    @Retry({ attempts: 3, backoff: fast })
    @Timeout(20)
    class Shared {
      @Process('a')
      async a(job: Job, id?: string): Promise<string> {
        runs[id!] = (runs[id!] ?? 0) + 1;

        if ((job.data as { hang?: boolean }).hang) return new Promise<never>(() => {});

        await Bun.sleep(2);
        throw new Error(`down ${id}`);
      }
    }
    @Module({ imports: [ResilienceModule.forRoot(quiet)], providers: [Shared] })
    class M {}
    const app = await start(M);
    const p = app.get(Shared);
    const job = { name: 'a', data: {} } as unknown as Job;

    await Promise.allSettled([p.a(job, 'c1'), p.a(job, 'c2'), p.a(job, 'c3')]);
    expect(runs).toEqual({ c1: 3, c2: 3, c3: 3 });
    // A call that timed out (its handler never settles) doesn't strip the timeout from the
    // next call with the same object.
    (job.data as { hang?: boolean }).hang = true;
    await expect(p.a(job, 'h1')).rejects.toMatchObject({ code: 'TIMEOUT' });
    await expect(p.a(job, 'h2')).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect([runs.h1, runs.h2]).toEqual([3, 3]);
  });

  test('ctx.bodyCached tells a cached body read from a raw ctx.req read', async () => {
    @Controller('/bc')
    class BodyCached {
      @Post('/read')
      async read(ctx: Ctx<'/read'>) {
        const before = ctx.bodyCached;

        await ctx.readBody();

        return { before, after: ctx.bodyCached, used: ctx.req.bodyUsed };
      }
      @Post('/form')
      async form(ctx: Ctx<'/form'>) {
        await ctx.formData();

        return { after: ctx.bodyCached };
      }
      @Post('/raw')
      async raw(ctx: Ctx<'/raw'>) {
        await ctx.req.text();

        return { after: ctx.bodyCached, used: ctx.req.bodyUsed };
      }
    }
    @Module({ controllers: [BodyCached] })
    class M {}
    const app = await start(M);
    const post = (path: string, body: string | URLSearchParams) =>
      app.handle(path, { method: 'POST', body }).then((r) => r.json());

    expect(await post('/bc/read', '{"a":1}')).toEqual({ before: false, after: true, used: true });
    expect(await post('/bc/form', new URLSearchParams({ a: '1' }))).toEqual({ after: true });
    expect(await post('/bc/raw', 'x')).toEqual({ after: false, used: true });
  });

  test('a method whose stages resolve to nothing still gets its own attempt 1', async () => {
    class Svc {
      @Timeout(false)
      async plain(signal?: AbortSignal) {
        const a = currentAttempt();

        return { attempt: a.attempt, same: a.signal === signal, source: a.source };
      }
      @Retry({ attempts: 2, backoff: fast })
      async outer() {
        const mine = currentAttempt().attempt;

        if (mine === 1) throw new Error('retry');

        // Called synchronously inside outer's attempt 2: it must see its own attempt 1.
        const inner = this.plain();

        return { mine, inner: await inner };
      }
    }
    @Module({ imports: [ResilienceModule.forRoot(quiet)], providers: [Svc] })
    class M {}
    const app = await start(M);
    const signal = new AbortController().signal;

    expect(await app.get(Svc).plain(signal)).toEqual({
      attempt: 1,
      same: true,
      source: 'Svc.plain',
    });
    expect(await app.get(Svc).outer()).toMatchObject({ mine: 2, inner: { attempt: 1 } });
  });

  test('@Retry on a POST route logs at boot that it will be skipped', async () => {
    const warnings: string[] = [];

    @Controller('/w')
    class W {
      @Post('/')
      @Retry()
      async create() {}
      @Post('/ok')
      @Retry({ idempotent: true })
      async idem() {}
      @Get('/')
      @Retry()
      async list() {}
    }
    @Module({
      imports: [
        ResilienceModule.forRoot({ logger: { log: () => {}, warn: (m) => warnings.push(m) } }),
      ],
      controllers: [W],
    })
    class M {}
    await start(M);
    expect(warnings).toEqual([
      '@Retry on W.create (POST) is skipped: only GET, HEAD and OPTIONS are retried. Use @Retry({ idempotent: true }) if running it twice is safe',
    ]);
  });
});

describe('observability', () => {
  test('events reach the EventEmitter as resilience.<type>, and the logger logs transitions', async () => {
    const logged: string[] = [];

    class Dep {
      @CircuitBreaker({ minimumCalls: 1 })
      async call(): Promise<never> {
        throw new Error('down');
      }
    }
    @Module({
      imports: [
        EventsModule.forRoot(),
        ResilienceModule.forRoot({
          logger: { log: (m) => logged.push(`log ${m}`), warn: (m) => logged.push(`warn ${m}`) },
        }),
      ],
      providers: [Dep],
    })
    class M {}
    const app = await start(M);
    const received: Array<[unknown, string | symbol]> = [];

    app.get(EventEmitter).on('resilience.**', (payload, event) => received.push([payload, event]));
    await expect(app.get(Dep).call()).rejects.toThrow('down');
    await expect(app.get(Dep).call()).rejects.toBeInstanceOf(CircuitOpenError);
    expect(received.map(([, e]) => e)).toEqual([
      'resilience.circuit-open',
      'resilience.circuit-rejected',
    ]);
    expect(received[0]![0]).toMatchObject({
      type: 'circuit-open',
      policy: 'Dep.call',
      source: 'Dep.call',
    });
    expect(logged).toEqual(['warn circuit breaker "Dep.call" opened (Dep.call)']);
    expect(
      app
        .get(ResilienceService)
        .circuitBreakers()
        .map((b) => [b.name, b.state]),
    ).toEqual([['Dep.call', 'open']]);
  });
});

// ------------------------------------------------------------------ typing
// Checked by `bun run typecheck`; never executed.
export function typingChecks() {
  class T {
    // @ts-expect-error a resilient method must return a promise (the wrapper is async)
    @Retry()
    sync() {
      return 1;
    }

    @Retry()
    @Timeout('1.5s')
    async fine(id: string) {
      return id;
    }

    // @ts-expect-error the fallback's parameters must match (error, ...args)
    @Fallback('wrongArgs')
    async withWrongFallback(id: string) {
      return id;
    }
    wrongArgs(_error: unknown, _id: number) {
      return '';
    }

    // @ts-expect-error a function fallback must accept the method's arguments
    @Fallback((_e: unknown, _n: number) => 'x')
    async withWrongFn(id: string) {
      return id;
    }
  }
  // @ts-expect-error durations are numbers or '<n>ms|s|m|h'
  Timeout('1.5 seconds');
  // @ts-expect-error unknown option
  Retry({ tries: 3 });

  return T;
}
