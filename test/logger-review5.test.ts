// Regressions from the fifth review: more credential keys and shapes, a credential cut in
// half by the length limit, file slices keeping their 206 with echoed ids, and `_key` clashes.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module } from 'bunavel';
import { Logger, LoggerModule } from 'bunavel/logger';
import { testLoggerOptions } from 'bunavel/logger/testing';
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

  return {
    logger,
    json: () =>
      out
        .join('')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

describe('credential keys', () => {
  test('passphrases, passcodes and run-together token and key names', () => {
    for (const k of [
      'passphrase',
      'ssh_passphrase',
      'passcode',
      'authtoken',
      'accesstoken',
      'sessionkey',
      'signingkey',
      'apikey',
      'sig',
    ])
      expect(`${k}: ${isSecretKey(k)}`).toBe(`${k}: true`);
  });
});

describe('credential values', () => {
  const cases: Array<[string, string]> = [
    [
      'Azure SAS in a query',
      'https://acct.blob.core.windows.net/c/b?sv=2022-11-02&se=2030&sig=AbCdEf123456%2Bsecret%3D',
    ],
    [
      'SharedAccessSignature',
      'BlobEndpoint=https://a.blob.core.windows.net/;SharedAccessSignature=sv=2022&sig=AbCdEf123456secret',
    ],
    [
      'PGP private key',
      '-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQOYBF9secretsecret\n-----END PGP PRIVATE KEY BLOCK-----',
    ],
    ['Anthropic key', 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'],
    ['OpenAI project key', 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'],
    ['GitLab token', 'glpat-AbCdEfGhIjKlMnOpQrSt'],
    ['npm token', 'npm_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'],
    ['a long Stripe key', `sk_live_${'A'.repeat(300)}`],
  ];

  for (const [name, value] of cases) {
    test(name, () => {
      const secret = value.includes('sig=') ? 'AbCdEf123456' : value.slice(10, 26);

      expect(redactText(value, Infinity, Infinity, 'credentials')).not.toContain(secret);
      const { logger, json } = lines();

      logger.info(`using ${value}`, { v: value });
      expect(JSON.stringify(json()[0])).not.toContain(secret);
    });
  }

  test('a private key block without its END is redacted to the end, however long', () => {
    const text = `key: -----BEGIN RSA PRIVATE KEY-----\n${'Q'.repeat(30_000)}secret-tail`;

    expect(redactText(text, Infinity, Infinity, 'credentials')).not.toContain('secret-tail');
  });
});

describe('the length limit', () => {
  test('a DSN cut in half by maxStringLength leaks no part of its password', () => {
    const { logger, json } = lines({ limits: { maxStringLength: 100 } });
    const dsn = `${'x'.repeat(80)} postgres://admin:hunter2-very-secret@db.internal:5432/app`;

    logger.info('m', { dsn });
    logger.info(dsn);

    for (const l of json()) {
      const text = JSON.stringify(l);

      expect(text).not.toContain('hunter2');
      expect(text).not.toMatch(/admin:h/);
    }
  });
});

describe('a `_key` that is taken', () => {
  test('moves to `__key`, nothing overwritten', () => {
    const { logger, json } = lines();

    logger.child({ n: 'binding', _n: 'binding-underscore' }).info('m', { n: 'line' });
    expect(json()[0]).toMatchObject({ n: 'line', _n: 'binding-underscore', __n: 'binding' });
  });
});

@Controller('/f')
class F {
  @Get('/slice')
  slice() {
    return new Response(Bun.file(import.meta.path).slice(0, 10));
  }
}

describe('echoed ids and file slices', () => {
  test('a Bun.file slice keeps its implicit 206 and Content-Range', async () => {
    await Bun.file(import.meta.path).text(); // Bun knows the file's size
    @Module({
      imports: [LoggerModule.forRoot(testLoggerOptions({ requestId: { echo: true } }))],
      controllers: [F],
    })
    class M {}
    const app = await Bunavel.create(M);

    opened.push(app);
    const server = await app.listen({ port: 0, hostname: '127.0.0.1' });
    const res = await fetch(`http://127.0.0.1:${server.port}/f/slice`);

    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 0-9/*');
    expect((await res.text()).length).toBe(10);
  });
});
