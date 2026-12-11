// Regressions from review: a log call never throws or crashes the process, credentials in
// field values are stripped, servers started inside a call don't inherit it, responses are
// never shared across requests, exit and shutdown lose no lines, and request ids agree.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, inject, Module, requestId, type Application } from 'bunavel';
import { InjectLogger, Logger, LoggerModule } from 'bunavel/logger';
import { captureLogs, testLoggerOptions } from 'bunavel/logger/testing';
import { MessagePattern, Transport, createClient } from 'bunavel/microservices';

const dir = mkdtempSync(join(tmpdir(), 'bunavel-logger-review-'));

afterAll(() => rmSync(dir, { recursive: true, force: true }));
const apps: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const app of apps.splice(0).reverse()) await app.close();
});

function lines(options: Parameters<typeof Logger.create>[0] = {}) {
  const out: string[] = [];
  const logger = Logger.create({
    format: 'json',
    buffer: false,
    ...options,
    destination: { write: (c: string) => void out.push(c) },
  });

  return {
    logger,
    json: () =>
      out
        .join('')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
  };
}

describe('a log call never throws', () => {
  test('throwing getters and Proxies among the arguments cost the line, not the caller', () => {
    const { logger, json } = lines();
    const calls = [
      () =>
        logger.info(
          {
            get err() {
              throw new Error('getter');
            },
          } as never,
          'x',
        ),
      () =>
        logger.info({ a: 1 }, 'm', {
          get b() {
            throw new Error('spread');
          },
        }),
      () =>
        logger.info(
          new Proxy(
            {},
            {
              getPrototypeOf() {
                throw new Error('proxy');
              },
            },
          ) as never,
        ),
    ];

    for (const call of calls) expect(call).not.toThrow();

    expect(json().map((l) => l.msg)).toEqual([
      'logger failed to write a info line: getter',
      'logger failed to write a info line: spread',
      'logger failed to write a info line: proxy',
    ]);
  });

  test('a destination whose async write rejects: no unhandled rejection, the line counts as dropped', async () => {
    const rejections: unknown[] = [];
    const onRejection = (e: unknown) => void rejections.push(e);

    process.on('unhandledRejection', onRejection);

    try {
      const logger = Logger.create({
        format: 'json',
        destination: {
          write: () => Promise.reject(new Error('sink down')),
          flush: () => Promise.resolve(),
        },
      });

      logger.info('hello');
      await logger.flush();
      await Bun.sleep(20);
      expect(rejections).toEqual([]);
      expect(logger.stats).toEqual({ written: 0, dropped: 1 });
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  test('a huge error message is cut before it is redacted', () => {
    const { logger, json } = lines();
    const error = new Error(`query failed: ${'user:pw@host a=b key: v '.repeat(800_000)}`);
    const started = performance.now();

    logger.error('db', error);
    expect(performance.now() - started).toBeLessThan(500);
    expect((json()[0].err.message as string).length).toBeLessThan(15_000);
  });
});

describe('credentials in field values', () => {
  test('URL userinfo, secret query values and secret pairs are stripped; hosts are kept', () => {
    const { logger, json } = lines();

    logger.info('in', {
      url: 'postgres://admin:hunter2secret@db.internal:5432/app',
      dsn: new URL('redis://default:s3cretpw@cache:6379'),
      req: new Request('http://x.test/cb?token=abc123SECRET&api_key=zzz&page=2'),
      note: 'login failed: password=hunter2',
    });
    const [l] = json();

    expect(l.url).toBe('postgres://[redacted]@db.internal:5432/app');
    expect(l.dsn).toBe('redis://[redacted]@cache:6379');
    expect(l.req.url).toBe('/cb?token=[redacted]&api_key=[redacted]&page=2');
    expect(l.note).toBe('login failed: password=[redacted]');
    expect(JSON.stringify(l)).not.toMatch(/hunter2|s3cretpw|abc123SECRET|zzz/);
  });
});

@Controller('/c')
class C {
  @InjectLogger() private readonly log!: Logger;
  static shared = new Response(null, { status: 204 });
  @Get('/x')
  x() {
    this.log.info('in-route');

    return 'ok';
  }
  @Get('/shared')
  shared() {
    return C.shared;
  }
}

async function start(options = {}, setup?: (app: Application) => void): Promise<Application> {
  @Module({ imports: [LoggerModule.forRoot(testLoggerOptions(options))], controllers: [C] })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);
  setup?.(app);
  await app.init();

  return app;
}

describe('request ids', () => {
  test('a Response the app reuses gets each request its own id, and is never changed', async () => {
    const app = await start({ requestId: { echo: true } });
    const a = (await app.handle('/c/shared')).headers.get('x-request-id');
    const b = (await app.handle('/c/shared')).headers.get('x-request-id');

    expect(a).not.toBeNull();
    expect(a).not.toBe(b);
    expect(C.shared.headers.get('x-request-id')).toBeNull();
  });

  test('mounts and 404s: requestId() sends the id the logs carry', async () => {
    const app = await start({ requestId: { echo: false } }, (a) => {
      a.use(requestId());
      a.mount('/ext', () => new Response('mounted'));
    });
    const logs = captureLogs(app.get(Logger));
    const mount = await app.handle('/ext/a');
    const missing = await app.handle('/nope');

    expect(mount.headers.get('x-request-id')).toBe(
      logs.find('GET /ext/a')!.fields.requestId as string,
    );
    expect(missing.headers.get('x-request-id')).toBe(
      logs.find('GET /nope')!.fields.requestId as string,
    );
  });

  test('a server started inside a call (a request here) gives its requests ids of their own', async () => {
    @Controller('/m')
    class Math {
      @InjectLogger() private readonly log!: Logger;
      @MessagePattern('sum')
      sum(values: number[]) {
        this.log.info('summing');

        return values.reduce((x, y) => x + y, 0);
      }
    }
    @Module({ imports: [LoggerModule.forRoot(testLoggerOptions())], controllers: [C] })
    class Inner {}
    @Module({ imports: [LoggerModule.forRoot(testLoggerOptions())], controllers: [Math] })
    class MathModule {}
    const inner = await Bunavel.create(Inner);
    const ms = await Bunavel.createMicroservice(MathModule, {
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
    });

    apps.push(inner, ms);
    let port = 0;

    @Controller('/boot')
    class Boot {
      private readonly log = inject(Logger);
      @Get('/')
      async boot() {
        this.log.info('booting');
        port = (await inner.listen({ port: 0, hostname: '127.0.0.1' })).port ?? 0;
        await ms.listen();

        return 'ok';
      }
    }
    @Module({ imports: [LoggerModule.forRoot(testLoggerOptions())], controllers: [Boot] })
    class Outer {}
    const outer = await Bunavel.create(Outer);

    apps.push(outer);
    const outerLogs = captureLogs(outer.get(Logger));
    const innerLogs = captureLogs(inner.get(Logger));
    const msLogs = captureLogs(ms.get(Logger));

    await outer.handle('/boot');
    const bootId = outerLogs.find('booting')!.fields.requestId;

    for (let i = 0; i < 2; i++) await fetch(`http://127.0.0.1:${port}/c/x`);

    const client = createClient({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: ms.port! },
    });

    apps.push(client);
    expect(await client.send('sum', [1, 2])).toBe(3);
    const ids = innerLogs.filter('in-route').map((r) => r.fields.requestId);

    expect(ids).toHaveLength(2);
    expect(new Set([...ids, bootId]).size).toBe(3);
    expect(msLogs.find('summing')!.fields.requestId).not.toBe(bootId);
  });
});

describe('nothing lost', () => {
  test('shutdown hooks of providers built before the logger still write their lines', async () => {
    const path = join(dir, 'shutdown.log');

    class Early {
      private readonly log = inject(Logger);
      onApplicationShutdown() {
        this.log.info('early-provider-shutdown-line');
      }
    }
    @Module({ providers: [Early] })
    class EarlyModule {}
    @Module({
      imports: [EarlyModule, LoggerModule.forRoot({ format: 'json', destination: { path } })],
    })
    class M {}
    const app = await Bunavel.create(M);

    await app.init();
    await app.close();
    expect(readFileSync(path, 'utf8')).toContain('early-provider-shutdown-line');
  });

  test('process.exit() with a full stdout pipe keeps every line, the fatal one included', async () => {
    const file = join(import.meta.dir, `.exit-full-${Bun.randomUUIDv7()}.ts`);

    writeFileSync(
      file,
      `import { Logger } from 'bunavel/logger';
       const logger = Logger.create({ format: 'json', destination: 'stdout' });
       const pad = 'x'.repeat(200);
       for (let i = 0; i < 20000; i++) {
         logger.info('line', { i, pad });
         if (i % 2000 === 1999) await Bun.sleep(30);
       }
       logger.fatal('FATAL-LAST');
       process.exit(1);`,
    );

    try {
      const proc = Bun.spawn(['bun', file], { stdout: 'pipe', stderr: 'ignore' });

      await Bun.sleep(1500); // nobody reads: the pipe fills
      const out = await new Response(proc.stdout).text();

      await proc.exited;
      const seen = new Set(out.match(/"i":\d+/g));

      expect(seen.size).toBe(20000);
      expect(out).toContain('FATAL-LAST');
    } finally {
      rmSync(file, { force: true });
    }
  });
});

describe('static files served from JavaScript', () => {
  test('get an access line like routes', async () => {
    const assets = join(dir, 'assets');

    rmSync(assets, { recursive: true, force: true });
    await Bun.write(join(assets, 'a.txt'), 'hi');
    const app = await start({}, (a) => a.useStaticAssets(assets, { prefix: '/assets' }));
    const logs = captureLogs(app.get(Logger));

    expect((await app.handle('/assets/a.txt')).status).toBe(200);
    expect(logs.find('GET /assets/a.txt 200')?.fields).toMatchObject({ route: '/assets/*' });
  });
});
