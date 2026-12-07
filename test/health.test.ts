import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, inject, type Class } from 'bunavel';
import {
  HealthCheckError,
  HealthCheckService,
  HealthModule,
  custom,
  diskCheck,
  httpCheck,
  memoryCheck,
  type HealthCheck,
  type HealthCheckResult,
  type HealthIndicator,
  type HealthModuleOptions,
} from 'bunavel/health';
import { listenLocal, serveLocal } from './fixtures/listen';

const quiet = { warn() {}, log() {} };

async function boot(options: HealthModuleOptions = {}, extra: Class[] = []) {
  @Module({
    imports: [HealthModule.forRoot({ logger: quiet, cacheTtl: 0, ...options })],
    controllers: extra,
  })
  class M {}
  return Bunavel.create(M);
}

async function json(res: Response): Promise<HealthCheckResult> {
  return (await res.json()) as HealthCheckResult;
}

const up = (name: string, data?: Record<string, unknown>) => custom(name, () => data);
const down = (name: string, message = 'broken') =>
  custom(name, () => {
    throw new Error(message);
  });

// ---- compile-time checks (typechecked by `bun run typecheck`, never run) ----

function _typeChecks(health: HealthCheckService) {
  const indicator: HealthIndicator = {
    name: 'mine',
    timeout: 50,
    check: ({ signal }) => (signal.aborted ? undefined : { extra: 1 }),
  };
  const checks: HealthCheck[] = [
    indicator,
    up('a'),
    async () => ({ terminus: { status: 'up' as const } }),
    memoryCheck({ heapUsed: '150mb', rss: 1024 }),
    diskCheck({ thresholdPercent: 0.9 }),
    httpCheck('https://example.com', { expectStatus: [200, 204] }),
  ];
  const result: Promise<HealthCheckResult> = health.check(checks, { timeout: 100 });
  void result.then((r) => {
    const s: 'ok' | 'error' | 'shutting_down' = r.status;
    const d: 'up' | 'down' | undefined = r.details.a?.status;
    void s;
    void d;
  });
  // @ts-expect-error a size needs a unit
  memoryCheck({ heapUsed: '150' });
  // @ts-expect-error status must be 'up' or 'down'
  void health.check([async () => ({ x: { status: 'ok' } })]);
  // @ts-expect-error an indicator needs a name
  void health.check([{ check: () => {} }]);
  // @ts-expect-error unknown option
  HealthModule.forRoot({ pth: '/h' });
}
void _typeChecks;

describe('HealthModule endpoints', () => {
  test('GET /health/live is ok with no checks; /health/ready runs the checks', async () => {
    const app = await boot({ checks: [up('db', { pool: 3 }), up('cache')] });
    const live = await app.handle('/health/live');
    expect(live.status).toBe(200);
    expect(live.headers.get('cache-control')).toBe('no-store');
    expect(await json(live)).toEqual({ status: 'ok', info: {}, error: {}, details: {} });

    const ready = await app.handle('/health/ready');
    expect(ready.status).toBe(200);
    expect(await json(ready)).toEqual({
      status: 'ok',
      info: { db: { status: 'up', pool: 3 }, cache: { status: 'up' } },
      error: {},
      details: { db: { status: 'up', pool: 3 }, cache: { status: 'up' } },
    });
    await app.close();
  });

  test('a failing check makes readiness 503 with its entry under error; liveness stays 200', async () => {
    const app = await boot({ checks: [up('db'), down('cache', 'connection refused')] });
    const ready = await app.handle('/health/ready');
    expect(ready.status).toBe(503);
    expect(await json(ready)).toEqual({
      status: 'error',
      info: { db: { status: 'up' } },
      error: { cache: { status: 'down', message: 'connection refused' } },
      details: {
        db: { status: 'up' },
        cache: { status: 'down', message: 'connection refused' },
      },
    });
    expect((await app.handle('/health/live')).status).toBe(200);
    await app.close();
  });

  test('custom path, trailing slash, HEAD, 405 and nothing else under the prefix', async () => {
    const app = await boot({ path: '/_status/', checks: [down('x')] });
    expect((await app.handle('/_status/live')).status).toBe(200);
    expect((await app.handle('/_status/live/')).status).toBe(200);
    const head = await app.handle('/_status/ready', { method: 'HEAD' });
    expect(head.status).toBe(503);
    expect(await head.text()).toBe('');
    const post = await app.handle('/_status/ready', { method: 'POST' });
    expect(post.status).toBe(405);
    expect(post.headers.get('allow')).toBe('GET, HEAD');
    expect((await app.handle('/_status')).status).toBe(404);
    expect((await app.handle('/_status/other')).status).toBe(404);
    expect((await app.handle('/health/live')).status).toBe(404);
    await app.close();
  });

  test('path: null serves nothing; HealthCheckService still works', async () => {
    const app = await boot({ path: null, checks: [up('a')] });
    expect((await app.handle('/health/live')).status).toBe(404);
    expect((await app.get(HealthCheckService).readiness()).status).toBe('ok');
    await app.close();
  });

  test('works on a real Bun.serve', async () => {
    const app = await boot({ checks: [up('a')] });
    const server = await listenLocal(app);
    const res = await fetch(new URL('/health/ready', server.url));
    expect(res.status).toBe(200);
    expect((await json(res)).details).toEqual({ a: { status: 'up' } });
    await app.close();
  });
});

describe('HealthCheckService (custom endpoints, like @HealthCheck())', () => {
  test('check() in a controller; respond() gives 200/503', async () => {
    @Controller('/status')
    class StatusController {
      private readonly health = inject(HealthCheckService);
      @Get('/')
      status() {
        return this.health.check([up('a')]);
      }
      @Get('/strict')
      strict() {
        return this.health.respond([up('a'), down('b')]);
      }
    }
    const app = await boot({}, [StatusController]);
    const ok = await app.handle('/status');
    expect(ok.status).toBe(200);
    expect(await json(ok)).toMatchObject({ status: 'ok', info: { a: { status: 'up' } } });
    const strict = await app.handle('/status/strict');
    expect(strict.status).toBe(503);
    expect(await json(strict)).toMatchObject({
      status: 'error',
      error: { b: { status: 'down', message: 'broken' } },
    });
    await app.close();
  });

  test('Terminus-style indicator functions', async () => {
    const app = await boot();
    const health = app.get(HealthCheckService);
    const result = await health.check([
      async () => ({ api: { status: 'up', version: 2 } }),
      () => ({ one: { status: 'up' }, two: { status: 'down', message: 'nope' } }),
      async function legacy() {
        throw new Error('legacy failed');
      },
      async () => {
        throw new Error('anonymous failed');
      },
    ]);
    expect(result.status).toBe('error');
    expect(result.details).toEqual({
      api: { status: 'up', version: 2 },
      one: { status: 'up' },
      two: { status: 'down', message: 'nope' },
      legacy: { status: 'down', message: 'legacy failed' },
      check3: { status: 'down', message: 'anonymous failed' },
    });
    await app.close();
  });

  test('custom(): true/void/data is up, false and throws are down, HealthCheckError adds data', async () => {
    const app = await boot();
    const result = await app.get(HealthCheckService).check([
      custom('void', () => {}),
      custom('true', () => true),
      custom('data', async () => ({ lag: 1 })),
      custom('false', () => false),
      custom('error', () => {
        throw new HealthCheckError('replica lagging', { lag: 30 });
      }),
      custom('coded', () => {
        throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
      }),
    ]);
    expect(result.info).toEqual({
      void: { status: 'up' },
      true: { status: 'up' },
      data: { status: 'up', lag: 1 },
    });
    expect(result.error).toEqual({
      false: { status: 'down', message: 'check returned false' },
      error: { status: 'down', lag: 30, message: 'replica lagging' },
      coded: { status: 'down', message: 'refused', code: 'ECONNREFUSED' },
    });
    await app.close();
  });

  test('duplicate names are rejected', async () => {
    expect(() => HealthModule.forRoot({ checks: [up('a'), up('a')] })).toThrow(
      'two checks are named "a"',
    );
    const app = await boot();
    const health = app.get(HealthCheckService);
    await expect(health.check([up('a'), up('a')])).rejects.toThrow('two checks are named "a"');
    // A Terminus-style function's keys are only known after it runs: a clash is a down entry.
    const result = await health.check([
      up('a'),
      () => ({ a: { status: 'up' } }),
      () => ({ a: { status: 'up' } }),
    ]);
    expect(result.status).toBe('error');
    expect(result.details).toEqual({
      a: { status: 'up' },
      'a#2': { status: 'down', message: 'duplicate check name "a"' },
      'a#3': { status: 'down', message: 'duplicate check name "a"' },
    });
    await app.close();
  });

  test('bad options fail at boot', () => {
    expect(() => HealthModule.forRoot({ timeout: 0 })).toThrow('timeout');
    expect(() => HealthModule.forRoot({ path: 'health' })).toThrow('path must start with "/"');
    expect(() => custom('', () => {})).toThrow('name');
    expect(() => custom('x', () => {}, { timeout: -1 })).toThrow('timeout');
    expect(() => memoryCheck({})).toThrow('heapUsed');
    // @ts-expect-error not a size
    expect(() => memoryCheck({ rss: 'lots' })).toThrow("a size like '150mb'");
    expect(() => diskCheck({})).toThrow('thresholdPercent');
    expect(() => diskCheck({ thresholdPercent: 90 })).toThrow('fraction');
    expect(() => httpCheck('not a url')).toThrow();
  });
});

describe('timeouts', () => {
  test('a hanging check is down within the timeout; the others still report', async () => {
    const app = await boot({
      timeout: 100,
      checks: [custom('hangs', () => new Promise(() => {})), up('fine')],
    });
    const start = performance.now();
    const res = await app.handle('/health/ready');
    const elapsed = performance.now() - start;
    expect(res.status).toBe(503);
    expect(elapsed).toBeGreaterThanOrEqual(95);
    expect(elapsed).toBeLessThan(500);
    expect(await json(res)).toEqual({
      status: 'error',
      info: { fine: { status: 'up' } },
      error: { hangs: { status: 'down', message: 'timed out after 100ms' } },
      details: {
        hangs: { status: 'down', message: 'timed out after 100ms' },
        fine: { status: 'up' },
      },
    });
    await app.close();
  });

  test('per-indicator timeout overrides the module default, and the signal aborts', async () => {
    const app = await boot({ timeout: 5000 });
    let aborted: unknown;
    const start = performance.now();
    const result = await app.get(HealthCheckService).check([
      custom(
        'slow',
        (signal) =>
          new Promise((resolve) => {
            signal.addEventListener('abort', () => {
              aborted = signal.reason;
              resolve(undefined);
            });
          }),
        { timeout: 50 },
      ),
    ]);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(result.error.slow).toEqual({ status: 'down', message: 'timed out after 50ms' });
    expect((aborted as Error).message).toBe('timed out after 50ms');
    await app.close();
  });

  test('check({ timeout }) overrides the default; checks run concurrently', async () => {
    const app = await boot();
    const sleepy = (name: string) => custom(name, () => Bun.sleep(80));
    const start = performance.now();
    const result = await app
      .get(HealthCheckService)
      .check([sleepy('a'), sleepy('b'), sleepy('c'), custom('d', () => Bun.sleep(1000))], {
        timeout: 150,
      });
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(400);
    expect(Object.keys(result.info)).toEqual(['a', 'b', 'c']);
    expect(result.error.d?.message).toBe('timed out after 150ms');
    await app.close();
  });
});

describe('security', () => {
  test('connection strings and key=value secrets are stripped from messages', async () => {
    const app = await boot();
    const result = await app.get(HealthCheckService).check([
      down('url', 'could not connect to postgres://admin:hunter2@db.internal:5432/app'),
      down('kv', 'auth failed: password=hunter2 token: abc123'),
      custom('data', () => {
        throw new HealthCheckError('failed for redis://:hunter2@cache:6379');
      }),
    ]);
    const text = JSON.stringify(result);
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('abc123');
    expect(text).not.toContain('db.internal');
    expect(result.error.url?.message).toBe('could not connect to [redacted url]');
    expect(result.error.kv?.message).toBe('auth failed: password=[redacted] token: [redacted]');
    await app.close();
  });

  test('details: false leaves only statuses; the logger still gets the message', async () => {
    const warnings: string[] = [];
    const logs: string[] = [];
    const app = await boot({
      details: false,
      checks: [up('db', { pool: 3 }), down('cache', 'refused at redis://:pw@10.0.0.1')],
      logger: { warn: (m) => warnings.push(m), log: (m) => logs.push(m) },
    });
    const res = await app.handle('/health/ready');
    expect(res.status).toBe(503);
    expect(await json(res)).toEqual({
      status: 'error',
      info: { db: { status: 'up' } },
      error: { cache: { status: 'down' } },
      details: { db: { status: 'up' }, cache: { status: 'down' } },
    });
    expect(warnings).toEqual(['[bunavel] health check "cache" is down: refused at [redacted url]']);
    // Logged on changes only, not on every probe.
    await app.handle('/health/ready');
    expect(warnings).toHaveLength(1);
    expect(logs).toEqual([]);
    // check({ details: true }) can still show them, e.g. behind an admin guard.
    const full = await app
      .get(HealthCheckService)
      .check([up('db', { pool: 3 })], { details: true });
    expect(full.details.db).toEqual({ status: 'up', pool: 3 });
    await app.close();
  });

  test('a check recovering is logged once', async () => {
    let healthy = false;
    const logs: string[] = [];
    const warnings: string[] = [];
    const app = await boot({
      checks: [custom('flaky', () => healthy)],
      logger: { warn: (m) => warnings.push(m), log: (m) => logs.push(m) },
    });
    await app.handle('/health/ready');
    healthy = true;
    await app.handle('/health/ready');
    await app.handle('/health/ready');
    expect(warnings).toHaveLength(1);
    expect(logs).toEqual(['[bunavel] health check "flaky" is up again']);
    await app.close();
  });
});

describe('shutdown', () => {
  test('readiness is 503 shutting_down as soon as shutdown starts; liveness stays 200', async () => {
    let checks = 0;
    const app = await boot({
      shutdownDelay: 300,
      checks: [custom('db', () => void checks++)],
    });
    const server = await listenLocal(app);
    const url = (p: string) => new URL(p, server.url);
    expect((await fetch(url('/health/ready'))).status).toBe(200);
    expect(checks).toBe(1);

    const closing = app.close('SIGTERM');
    await Bun.sleep(20);
    const ready = await fetch(url('/health/ready'));
    expect(ready.status).toBe(503);
    expect(await json(ready)).toEqual({
      status: 'shutting_down',
      info: {},
      error: {},
      details: {},
    });
    expect(checks).toBe(1); // no dependency is touched while draining
    const live = await fetch(url('/health/live'));
    expect(live.status).toBe(200);
    expect(app.get(HealthCheckService).isShuttingDown).toBe(true);

    const start = performance.now();
    await closing;
    // The server kept serving for the rest of shutdownDelay before it stopped.
    expect(performance.now() - start).toBeGreaterThan(200);
  });

  test('custom endpoints also answer shutting_down, unless ignoreShutdown', async () => {
    const app = await boot();
    const health = app.get(HealthCheckService);
    await app.close();
    expect((await health.check([up('a')])).status).toBe('shutting_down');
    const res = await health.respond([up('a')]);
    expect(res.status).toBe(503);
    expect((await health.check([up('a')], { ignoreShutdown: true })).status).toBe('ok');
  });
});

describe('memoryCheck, diskCheck, httpCheck', () => {
  let server: ReturnType<typeof Bun.serve>;
  beforeAll(() => {
    server = serveLocal({
      routes: {
        '/ok': () => new Response('fine'),
        '/teapot': () => new Response('no', { status: 418 }),
        '/slow': async () => {
          await Bun.sleep(2000);
          return new Response('late');
        },
        '/redirect': () => Response.redirect('/ok', 302),
      },
    });
  });
  afterAll(() => server.stop(true));

  test('memoryCheck: under and over the thresholds', async () => {
    const app = await boot();
    const usage = process.memoryUsage();
    const result = await app
      .get(HealthCheckService)
      .check([
        memoryCheck({ heapUsed: '64gb', rss: '64gb' }),
        memoryCheck({ name: 'heap', heapUsed: 1 }),
        memoryCheck({ name: 'rss', rss: '1kb' }),
      ]);
    expect(result.info.memory).toMatchObject({ status: 'up' });
    expect(typeof result.info.memory?.heapUsed).toBe('number');
    expect(result.error.heap?.message).toMatch(/^heapUsed [\d.]+[KMG]?B is over 1B$/);
    expect(result.error.rss?.message).toMatch(/^rss [\d.]+[KMG]B is over 1KB$/);
    expect(usage.rss).toBeGreaterThan(0);
    await app.close();
  });

  test('diskCheck: statfs on a real filesystem', async () => {
    const app = await boot();
    const result = await app
      .get(HealthCheckService)
      .check([
        diskCheck({ path: import.meta.dir, thresholdPercent: 1 }),
        diskCheck({ name: 'tiny', path: import.meta.dir, minFree: 1 }),
        diskCheck({ name: 'huge', path: import.meta.dir, minFree: '1000tb' }),
        diskCheck({ name: 'missing', path: '/definitely/not/here', minFree: 1 }),
      ]);
    const disk = result.info.disk!;
    expect(disk.status).toBe('up');
    expect(disk.total as number).toBeGreaterThan(disk.free as number);
    expect(disk.usedPercent as number).toBeGreaterThan(0);
    expect(disk.usedPercent as number).toBeLessThan(1);
    expect(result.info.tiny?.status).toBe('up');
    expect(result.error.huge?.message).toMatch(/free, under 1000TB$/);
    expect(result.error.missing).toMatchObject({ status: 'down', code: 'ENOENT' });
    await app.close();
  });

  test('httpCheck: status matching, timeouts through the AbortSignal, refused, URL never shown', async () => {
    const app = await boot();
    const base = server.url;
    // Bound on 127.0.0.1, where deadUrl points (a '*' bind could share a port held there).
    const closed = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
    const deadUrl = `http://user:secret@127.0.0.1:${closed.port}/x?token=abc`;
    closed.stop(true);
    const start = performance.now();
    const result = await app.get(HealthCheckService).check([
      httpCheck(new URL('/ok', base)),
      httpCheck(new URL('/teapot', base), { name: 'teapot', expectStatus: 418 }),
      httpCheck(new URL('/teapot', base), { name: 'wrong' }),
      httpCheck(new URL('/redirect', base), { name: 'redirect', expectStatus: [200] }),
      httpCheck(new URL('/redirect', base), {
        name: 'manual',
        redirect: 'manual',
        expectStatus: (s) => s === 302,
      }),
      httpCheck(new URL('/slow', base), { name: 'slow', timeout: 100 }),
      httpCheck(deadUrl, { name: 'dead' }),
    ]);
    expect(performance.now() - start).toBeLessThan(1500);
    expect(result.info).toEqual({
      http: { status: 'up', statusCode: 200 },
      teapot: { status: 'up', statusCode: 418 },
      redirect: { status: 'up', statusCode: 200 },
      manual: { status: 'up', statusCode: 302 },
    });
    expect(result.error.wrong).toEqual({
      status: 'down',
      statusCode: 418,
      message: 'unexpected status 418',
    });
    expect(result.error.slow).toEqual({ status: 'down', message: 'timed out after 100ms' });
    expect(result.error.dead).toMatchObject({ status: 'down', code: 'ECONNREFUSED' });
    const text = JSON.stringify(result);
    expect(text).not.toContain('secret');
    expect(text).not.toContain('token=abc');
    await app.close();
  });
});
