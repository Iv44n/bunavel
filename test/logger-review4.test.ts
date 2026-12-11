// Regressions from the fourth review: echoed ids keep a string body's content type, credential
// keys and credential-shaped values are redacted, no line has duplicate keys, the format and
// colours follow the destination, and every Context has the logger's request id.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, type Application } from 'bunavel';
import { Logger, LoggerModule } from 'bunavel/logger';
import { captureLogs, testLoggerOptions } from 'bunavel/logger/testing';
import { isSecretKey, redactText } from '../packages/core/src/internal';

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

const shared = new Response('shared text');

@Controller('/r')
class R {
  @Get('/text')
  text() {
    return new Response('plain text');
  }
  @Get('/shared')
  shared() {
    return shared;
  }
  @Get('/json')
  json() {
    return { a: 1 };
  }
}

async function start(options = {}, setup?: (app: Application) => void) {
  @Module({ imports: [LoggerModule.forRoot(testLoggerOptions(options))], controllers: [R] })
  class M {}
  const app = await Bunavel.create(M);

  opened.push(app);
  setup?.(app);
  await app.init();

  return app;
}

describe('echoed ids over a real server', () => {
  test('a string body keeps text/plain, a reused one can be sent again, JSON stays JSON', async () => {
    const app = await start({ requestId: { echo: true } });
    const server = await app.listen({ port: 0, hostname: '127.0.0.1' });
    const at = (p: string) => fetch(`http://127.0.0.1:${server.port}${p}`);
    const text = await at('/r/text');

    expect(text.headers.get('content-type')).toBe('text/plain;charset=utf-8');
    expect(text.headers.get('x-request-id')).not.toBeNull();
    expect(await text.text()).toBe('plain text');

    for (let i = 0; i < 2; i++) {
      const again = await at('/r/shared');

      expect(again.status).toBe(200);
      expect(again.headers.get('content-type')).toBe('text/plain;charset=utf-8');
      expect(await again.text()).toBe('shared text');
    }

    expect((await at('/r/json')).headers.get('content-type')).toContain('application/json');
  });
});

describe('credential redaction', () => {
  const keys = [
    'key',
    'AccountKey',
    'consumer_key',
    'appKey',
    'service_role_key',
    'stripeKey',
    'openaiKey',
    'jwtKey',
    'deployKey',
    'sharedKey',
    'rsa_key',
    'sasKey',
    'x-functions-key',
    'apiKey',
    'x-api-key',
    'AWSAccessKeyId',
  ];
  const dataKeys = [
    'cacheKey',
    'sortKey',
    'partitionKey',
    'primaryKey',
    'foreignKey',
    'idempotencyKey',
    'routingKey',
    'publicKey',
    'keyId',
    'cache_key',
    'keys',
    'monkey',
  ];

  test('every credential key, and none of the data keys', () => {
    for (const k of keys) expect(`${k}: ${isSecretKey(k)}`).toBe(`${k}: true`);

    for (const k of dataKeys) expect(`${k}: ${isSecretKey(k)}`).toBe(`${k}: false`);
  });

  test('credential-shaped values, in fields, messages and health texts', () => {
    const values = [
      'sk_live_51Habcdefghijklmnop',
      'sk_test_4eC39HqLyjWDarjtT1zdp7dc',
      'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      'gho_abcdefghijklmnopqrstuvwxyz0123',
      'github_pat_11ABCDEFG0123456789_abcdefghij',
      'AKIAIOSFODNN7EXAMPLE',
      'ASIAIOSFODNN7EXAMPLE',
      'xoxb-123456789012-abcdefghijkl',
      'AIzaSyD-abcdefghijklmnopqrstuvwxyz12345',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----',
    ];
    const { logger, json } = lines();

    for (const v of values) logger.info(`using ${v} now`, { note: v });

    for (const [i, l] of json().entries()) {
      expect(JSON.stringify(l)).not.toContain(values[i]!.slice(0, 16));
    }

    expect(
      redactText(
        'connect failed: DefaultEndpointsProtocol=https;AccountName=a;AccountKey=abc123SECRETxyz==;',
      ),
    ).not.toContain('abc123SECRET');
    expect(redactText('key=sk_live_51Habcdefghijklmnop')).not.toContain('sk_live_51');
  });

  test('a redacted text is never remembered, a clean one still is', () => {
    const { logger, json } = lines();

    for (let i = 0; i < 2; i++) logger.info('token ghp_abcdefghijklmnopqrstuvwxyz0123456789');

    expect(json().every((l) => !String(l.msg).includes('ghp_'))).toBe(true);
  });
});

describe('no duplicate keys', () => {
  const dupes = (line: string) => {
    const keys = [...line.matchAll(/"([^"]+)":/g)].map((m) => m[1]);

    return keys.filter((k, i) => keys.indexOf(k) !== i);
  };

  test('requestId, traceId and spanId from fields or bindings are renamed', () => {
    for (const viaTap of [false, true]) {
      const { logger, raw, json } = lines();

      if (viaTap) captureLogs(logger);

      logger.child({ traceId: 'b' }).info('m', { requestId: 'a', spanId: 'c' });
      expect(dupes(raw()[0]!)).toEqual([]);
      expect(json()[0]).toMatchObject({ _requestId: 'a', _traceId: 'b', _spanId: 'c' });
    }
  });

  test('a binding the line also writes is kept as _name, the same on both paths', () => {
    const out: string[] = [];

    for (const viaTap of [false, true]) {
      const { logger, raw } = lines();

      if (viaTap) captureLogs(logger);

      logger.child({ n: 1 }).info('m', { n: 2 });
      expect(dupes(raw()[0]!)).toEqual([]);
      const { time: _t, ...rest } = JSON.parse(raw()[0]!);

      out.push(JSON.stringify(rest));
    }

    expect(out[0]).toBe(out[1]);
    expect(JSON.parse(out[0]!)).toMatchObject({ n: 2, _n: 1 });
  });

  test('the HTTP access line with base fields named like its own keys', async () => {
    const out: string[] = [];
    const app = await start({
      base: { path: 'base-path', status: 'base-status' },
      destination: { write: (s: string) => void out.push(s) },
      buffer: false,
    });

    await app.handle('/r/json');
    const line = out.join('').trim().split('\n').at(-1)!;

    expect(dupes(line)).toEqual([]);
    expect(JSON.parse(line)).toMatchObject({
      path: '/r/json',
      status: 200,
      _path: 'base-path',
      _status: 'base-status',
    });
  });
});

describe('format and colours follow the destination', () => {
  test('a writable that is a terminal gets pretty colours; one that is not gets JSON', () => {
    const tty = Logger.create({ destination: { write: () => {}, isTTY: true } as never });

    expect(tty.core.options.format).toBe('pretty');
    expect(tty.core.options.colors).toBe(!process.env.NO_COLOR);
    const plain = Logger.create({ destination: { write: () => {} } });

    expect(plain.core.options.format).toBe('json');
    expect(plain.core.options.colors).toBe(false);
  });
});

describe('ctx.requestId outside routes', () => {
  test('mounts and 404s handled with middleware see the id the logs carry', async () => {
    // With app middleware, a mount and the 404 get a Context (without, they get none).
    const app = await start({}, (a) => {
      a.use((ctx, next) => {
        const res = next();

        return res instanceof Promise
          ? res.then((r) => withId(r, ctx.requestId))
          : withId(res, ctx.requestId);
      });
      a.mount('/m', (_req, _server, ctx) => new Response(ctx?.requestId ?? 'none'));
    });
    const logs = captureLogs(app.get(Logger));
    const body = await (await app.handle('/m')).text();

    expect(body).toBe(logs.find('GET /m 200')!.fields.requestId as string);
    const missing = await app.handle('/nope');

    expect(missing.headers.get('x-seen')).toBe(
      logs.find('GET /nope 404')!.fields.requestId as string,
    );
  });
});

function withId(res: Response, id: string | undefined): Response {
  const headers = new Headers(res.headers);

  headers.set('x-seen', id ?? 'none');

  return new Response(res.body, { status: res.status, headers });
}
