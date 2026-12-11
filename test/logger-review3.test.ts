// Regressions from the third review: the redaction cache keeps nothing alive, requestId()
// decides the id, timers started by a WebSocket's open() don't inherit the upgrade, lazy
// thenables are awaited, deferred jobs aren't failures, 'silent' access logs are off,
// reserved keys can't be spoofed, detached methods work, and narrower key redaction.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, inject, Module, requestId, type Application } from 'bunavel';
import { Logger, LoggerModule } from 'bunavel/logger';
import { captureLogs, testLoggerOptions } from 'bunavel/logger/testing';
import { WebSocketGateway, type OnGatewayConnection } from 'bunavel/ws';
import { isSecretKey, observe } from '../packages/core/src/internal';

const opened: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
});

function lines(options: Parameters<typeof Logger.create>[0] = {}) {
  const out: string[] = [];
  const logger = Logger.create({
    format: 'json',
    buffer: false,
    ...options,
    destination: { write: (c: string) => void out.push(c) },
  });
  const raw = () => out.join('').trim().split('\n').filter(Boolean);

  return { logger, raw, json: () => raw().map((l) => JSON.parse(l) as Record<string, unknown>) };
}

@Controller('/c')
class C {
  private readonly log = inject(Logger);
  @Get('/')
  c() {
    this.log.info('in route');

    return 'ok';
  }
}

async function start(options = {}, setup?: (app: Application) => void, providers: unknown[] = []) {
  @Module({
    imports: [LoggerModule.forRoot(testLoggerOptions(options))],
    controllers: [C],
    providers: providers as never,
  })
  class M {}
  const app = await Bunavel.create(M);

  opened.push(app);
  setup?.(app);
  await app.init();

  return app;
}

describe('the redaction cache', () => {
  test('keeps no large string alive through a short slice of it', () => {
    let sink = 0;
    const logger = Logger.create({
      format: 'json',
      buffer: false,
      destination: { write: (s: string) => void (sink += s.length) },
    });

    Bun.gc(true);
    const before = process.memoryUsage().rss;

    for (let i = 0; i < 200; i++) {
      const big = `${i}:`.padEnd(5_000_000, 'x');

      logger.info('field', { part: big.slice(2, 42) + i });
    }

    Bun.gc(true);
    expect(process.memoryUsage().rss - before).toBeLessThan(300 * 1024 * 1024);
    expect(sink).toBeGreaterThan(0);
  });

  test('a text with a credential is redacted every time (it is never cached)', () => {
    const { logger, json } = lines();

    for (let i = 0; i < 3; i++) logger.info('login token=abc123SECRET');

    expect(json().map((l) => l.msg)).toEqual(Array(3).fill('login token=[redacted]'));
  });
});

describe('requestId() with LoggerModule', () => {
  test('its own options decide, and logs, the access line and the response agree', async () => {
    const app = await start({ requestId: { trustIncoming: true } }, (a) =>
      a.use(requestId({ trustIncoming: false, generate: () => 'mw-generated-id' })),
    );
    const logs = captureLogs(app.get(Logger));
    const res = await app.handle('/c', { headers: { 'x-request-id': 'client-chosen' } });

    expect(res.headers.get('x-request-id')).toBe('mw-generated-id');
    expect(logs.find('in route')!.fields.requestId).toBe('mw-generated-id');
    expect(logs.find('GET /c 200')!.fields.requestId).toBe('mw-generated-id');
  });

  test('with requestId: false on the logger, lines carry the middleware id', async () => {
    const app = await start({ requestId: false }, (a) =>
      a.use(requestId({ generate: () => 'only-mw' })),
    );
    const logs = captureLogs(app.get(Logger));

    await app.handle('/c');
    expect(logs.find('in route')!.fields.requestId).toBe('only-mw');
  });
});

describe('WebSocket open()', () => {
  test("a timer started in handleConnection doesn't carry the upgrade request's id", async () => {
    let log!: Logger;

    @WebSocketGateway('/ws')
    class Gw implements OnGatewayConnection {
      private readonly logger = inject(Logger);
      handleConnection() {
        log = this.logger;
        setTimeout(() => this.logger.info('from timer'), 10);
      }
    }
    const app = await start({}, undefined, [Gw]);
    const logs = captureLogs(app.get(Logger));
    const server = await app.listen({ port: 0, hostname: '127.0.0.1' });
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);

    await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));

    for (let i = 0; i < 100 && !logs.find('from timer'); i++) await Bun.sleep(10);

    ws.close();
    expect(log).toBeDefined();
    expect(logs.find('from timer')!.fields.requestId).toBeUndefined();
  });
});

describe('observe()', () => {
  test('awaits a lazy thenable once, and its rejection reaches the caller and the call', async () => {
    const app = await start({ accessLog: { cqrs: true } });
    const logs = captureLogs(app.get(Logger));
    const instrumentation = (app as unknown as { container: { instrumentation: never } }).container
      .instrumentation;
    let runs = 0;
    const lazy = (fail: boolean) => ({
      // oxlint-disable-next-line unicorn/no-thenable -- a lazy query builder's shape
      then(ok: (v: number) => unknown, ko: (e: unknown) => unknown) {
        runs++;

        return new Promise((r) => setTimeout(r, 20)).then(() =>
          fail ? ko(new Error('query failed')) : ok(5),
        );
      },
    });
    const begin = () => ({ kind: 'internal' as const, op: 'command' as const, name: 'Lazy' });
    const okResult = observe(instrumentation, begin, () => lazy(false));

    expect(logs.find('Lazy ok')).toBeUndefined(); // not ended before it settles
    expect(await okResult).toBe(5);
    await expect(observe(instrumentation, begin, () => lazy(true))).rejects.toThrow('query failed');
    expect(runs).toBe(2);
    expect(logs.find('Lazy ok')).toBeDefined();
    expect(logs.find('Lazy failed')?.level).toBe('error');
  });
});

describe('deferred jobs', () => {
  test('a control-flow error is a deferred outcome: no error line', async () => {
    const app = await start({});
    const logs = captureLogs(app.get(Logger));
    const instrumentation = (app as unknown as { container: { instrumentation: never } }).container
      .instrumentation;

    class DelayedError extends Error {
      override name = 'DelayedError';
    }
    const run = observe(
      instrumentation,
      () => ({ kind: 'consumer' as const, op: 'job' as const, name: 'emails/send', root: true }),
      async () => {
        throw new DelayedError('bullmq:movedToDelayed');
      },
      undefined,
      (e) => ((e as Error).name === 'DelayedError' ? { outcome: 'deferred' as const } : undefined),
    );

    await expect(run).rejects.toThrow('movedToDelayed');
    const line = logs.find('emails/send deferred')!;

    expect(line.level).toBe('info');
    expect(line.fields.outcome).toBe('deferred');
  });
});

describe('access log levels', () => {
  test("'silent' turns that access log off", async () => {
    const app = await start({ accessLog: { http: { level: 'silent' } } });
    const logs = captureLogs(app.get(Logger));

    await app.handle('/c');
    expect(logs.records.filter((r) => r.context === 'http')).toEqual([]);
    expect(JSON.stringify(logs.records)).not.toContain('undefined');
  });
});

describe('reserved keys', () => {
  test("fields and bindings can't override or duplicate the line's own keys", () => {
    for (const viaTap of [false, true]) {
      const { logger, raw } = lines();

      if (viaTap) captureLogs(logger); // the record path

      logger
        .child({ level: 'fatal', context: 'Billing' })
        .info('real', { msg: 'fake', time: 1, err: 'x' });
      const line = raw()[0]!;

      expect(line.match(/"level":/g)).toHaveLength(1);
      expect(line.match(/"msg":/g)).toHaveLength(1);
      const parsed = JSON.parse(line);

      expect(parsed).toMatchObject({
        level: 'info',
        msg: 'real',
        _level: 'fatal',
        _msg: 'fake',
        _time: 1,
        _err: 'x',
        context: 'Billing',
      });
    }
  });
});

describe('detached methods', () => {
  test('work unbound', async () => {
    const { logger, json } = lines();
    const { info } = logger;

    info('detached');
    await Promise.reject(new Error('boom')).catch(logger.child({ s: 1 }).error);
    expect(json().map((l) => l.msg)).toEqual(['detached', 'boom']);
    expect(json()[1]!.s).toBe(1);
  });
});

describe('serializers that log', () => {
  test("a nested line doesn't see the outer line's objects as cycles", () => {
    const { logger, json } = lines();
    const obj: Record<string, unknown> = { a: 1 };

    obj.toJSON = () => {
      logger.info('inner', { same: { a: 1, ref: other } });

      return { a: 1 };
    };

    const other = { b: 2 };

    logger.info('outer', { obj, other });
    const inner = json().find((l) => l.msg === 'inner')!;

    expect(inner.same).toEqual({ a: 1, ref: { b: 2 } });
  });
});

describe('key redaction', () => {
  // Round 4 went back to any `key` suffix, with known data keys exempt (see logger-review4).
  test('data keys stay, credential keys go', () => {
    for (const key of [
      'apiKey',
      'x-api-key',
      'AWSAccessKeyId',
      'secret_key',
      'private_key',
      'password',
      'accessToken',
      'key',
    ])
      expect(isSecretKey(key)).toBe(true);

    for (const key of ['cacheKey', 'sortKey', 'partitionKey', 'keys', 'monkey'])
      expect(isSecretKey(key)).toBe(false);

    const { logger, json } = lines();

    logger.info('loaded', { cacheKey: 'k1', apiKey: 'shh' });
    expect(json()[0]).toMatchObject({ cacheKey: 'k1', apiKey: '[redacted]' });
  });
});
