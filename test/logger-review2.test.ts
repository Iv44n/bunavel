// Regressions from the second review: the direct JSON access line is redacted, echoed ids
// don't tee streamed bodies, close() can't hang, assign() reaches the access line, every 404
// is logged, wall time follows the clock, and default loggers follow their own app.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, inject, Module, type Application, type Ctx } from 'bunavel';
import { LOCKS_OPTIONS, LocksModule } from 'bunavel/locks';
import 'bunavel/microservices';
import { Logger, LoggerModule } from 'bunavel/logger';
import { captureLogs, testLoggerOptions } from 'bunavel/logger/testing';
import { epochMs, observe } from '../packages/core/src/internal';
import index from './fixtures/fullstack/index.html';

const apps: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const app of apps.splice(0).reverse()) await app.close();
});

let cancelled = false;

@Controller('/c')
class C {
  @Get('/t/:token')
  t(ctx: Ctx<'/t/:token'>) {
    return { ok: ctx.params.token.length };
  }
  @Get('/stream')
  stream() {
    cancelled = false;
    let n = 0;

    return new Response(
      new ReadableStream({
        async pull(c) {
          await Bun.sleep(5);
          c.enqueue(new TextEncoder().encode(`chunk ${n++}\n`));
        },
        cancel() {
          cancelled = true;
        },
      }),
    );
  }
}

async function start(options = {}, setup?: (app: Application) => void, controllers = [C]) {
  @Module({ imports: [LoggerModule.forRoot(testLoggerOptions(options))], controllers })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);
  setup?.(app);
  await app.init();

  return app;
}

describe('the direct JSON access line', () => {
  test('redacts the path and user agent, as a record would', async () => {
    const out: string[] = [];
    const app = await start({
      destination: { write: (s: string) => void out.push(s) },
      buffer: false,
      accessLog: { http: { userAgent: true } },
    });
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlc2ln';

    await app.handle(`/c/t/${jwt}`, { headers: { 'user-agent': 'bot token=s3cr3tvalue' } });
    await app.get(Logger).flush();
    const line = JSON.parse(out.join('').trim().split('\n').at(-1)!);

    expect(line.msg).toMatch(/^GET \/c\/t\/\S+ 200 /);
    expect(JSON.stringify(line)).not.toContain(jwt);
    expect(JSON.stringify(line)).not.toContain('s3cr3tvalue');
    expect(line.route).toBe('/c/t/:token');
  });

  test('a malformed Content-Length is left out', async () => {
    const out: string[] = [];

    @Controller('/b')
    class B {
      @Get('/')
      b() {
        return new Response('x', { headers: { 'content-length': 'nope' } });
      }
    }
    const app = await start(
      {
        destination: { write: (s: string) => void out.push(s) },
        buffer: false,
        accessLog: { http: { bytes: true } },
      },
      undefined,
      [C, B] as never,
    );

    await app.handle('/b');
    await app.get(Logger).flush();
    const line = JSON.parse(out.join('').trim().split('\n').at(-1)!);

    expect(line.msg).toMatch(/^GET \/b /);
    expect('bytes' in line).toBe(false);
  });
});

describe('echoed request ids', () => {
  test("a streamed body isn't teed: a client's disconnect reaches cancel()", async () => {
    const app = await start({ requestId: { echo: true } });
    const server = await app.listen({ port: 0, hostname: '127.0.0.1' });
    const abort = new AbortController();
    const res = await fetch(`http://127.0.0.1:${server.port}/c/stream`, { signal: abort.signal });

    expect(res.headers.get('x-request-id')).not.toBeNull();
    await res.body!.getReader().read();
    abort.abort();

    for (let i = 0; i < 100; i++) {
      if (cancelled) break;

      await Bun.sleep(10);
    }

    expect(cancelled).toBe(true);
  });
});

describe('closing', () => {
  test('a destination that never takes a batch: close() returns by its deadline', async () => {
    const logger = Logger.create({
      format: 'json',
      destination: { write: () => new Promise(() => {}) },
    });

    logger.info('stuck');
    await Bun.sleep(20);
    logger.info('behind it');
    const started = performance.now();

    await logger.core.close();
    expect(performance.now() - started).toBeLessThan(3000);
    expect(logger.stats).toEqual({ written: 0, dropped: 2 });
  }, 10_000);

  test('unbuffered output still bounds what waits behind a slow write', () => {
    const logger = Logger.create({
      format: 'json',
      buffer: false,
      destination: { write: () => new Promise(() => {}) },
    });
    // Fields are cut to 10 000 characters: 1 000 lines are past the default 8 MiB.
    const big = 'x'.repeat(10_000);

    for (let i = 0; i < 1000; i++) logger.info('big', { big });

    expect(logger.stats.dropped).toBeGreaterThan(0);
  });
});

describe('logger.assign()', () => {
  test('inside a nested call, reaches the request access line', async () => {
    @Controller('/n')
    class N {
      private readonly log = inject(Logger);
      @Get('/')
      n() {
        const instrumentation = (app as unknown as { container: { instrumentation: never } })
          .container.instrumentation;

        observe(
          instrumentation,
          () => ({ kind: 'internal', op: 'span', name: 'inner' }),
          () => this.log.assign({ userId: 7 }),
        );

        return 'ok';
      }
    }
    const app: Application = await start({}, undefined, [C, N] as never);
    const logs = captureLogs(app.get(Logger));

    await app.handle('/n');
    expect(logs.find('GET /n 200')?.fields.userId).toBe(7);
  });
});

describe('404s get access lines', () => {
  test('a useHtml() reservation miss, in process', async () => {
    const app = await start({}, (a) => a.useHtml('/*', index));
    const logs = captureLogs(app.get(Logger));

    expect((await app.handle('/api/nope')).status).toBe(404);
    expect(logs.find('GET /api/nope 404')).toBeDefined();
  });

  test('the bare static prefix redirect', async () => {
    const app = await start({}, (a) =>
      a.useStaticAssets(import.meta.dir, { prefix: '/files', native: false }),
    );
    const logs = captureLogs(app.get(Logger));

    expect((await app.handle('/files')).status).toBe(301);
    expect(logs.find('GET /files 301')).toBeDefined();
  });
});

describe('wall time', () => {
  test('follows a step of the system clock within a second', async () => {
    const real = Date.now;

    try {
      Date.now = () => real() + 3_600_000;
      await Bun.sleep(1100);
      expect(Math.abs(epochMs(Bun.nanoseconds()) - Date.now())).toBeLessThan(50);
    } finally {
      Date.now = real;
    }

    await Bun.sleep(1100);
    expect(Math.abs(epochMs(Bun.nanoseconds()) - Date.now())).toBeLessThan(50);
  });
});

describe('default loggers', () => {
  test("a forRoot() package's default logger writes to its own app's LoggerModule", async () => {
    const make = async () => {
      @Module({ imports: [LoggerModule.forRoot(testLoggerOptions()), LocksModule.forRoot()] })
      class M {}
      const app = await Bunavel.create(M);

      apps.push(app);
      await app.init();

      return app;
    };

    const a = await make();
    const b = await make();
    const logsA = captureLogs(a.get(Logger));
    const logsB = captureLogs(b.get(Logger));
    const options = a.get(LOCKS_OPTIONS) as unknown as { logger: { warn(m: string): void } };

    options.logger.warn('from-a');
    expect(logsA.find('from-a')).toBeDefined();
    expect(logsB.find('from-a')).toBeUndefined();
  });
});

describe('a standalone microservice that fails to build', () => {
  test('still runs the framework shutdown phase (the logger closes)', async () => {
    let closed = 0;

    class Probe {
      onFrameworkShutdown() {
        closed++;
      }
    }
    @Module({ providers: [Probe] })
    class M {}
    // A strategy that isn't one: refused once the app is built.
    const failed = Bunavel.createMicroservice(M, { strategy: {} } as never);

    await expect(failed).rejects.toThrow();
    expect(closed).toBe(1);
  });
});
