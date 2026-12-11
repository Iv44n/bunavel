// listen({ tls }): Bun.serve's built-in TLS (https://bun.com/docs/runtime/http/tls).
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bunavel, Controller, Get, Module, type Ctx, type ListenOptions } from 'bunavel';
import { SubscribeMessage, WebSocketGateway, type WsCtx } from 'bunavel/ws';
import { listenLocal } from './fixtures/listen';

@Controller('/tls')
class TlsController {
  @Get('/hello')
  hello(ctx: Ctx<'/hello'>) {
    return { url: ctx.req.url };
  }
}

@WebSocketGateway('/ws')
class DefaultGateway {
  @SubscribeMessage('ping')
  ping(ctx: WsCtx) {
    return { pong: ctx.data };
  }
}

@WebSocketGateway('/ws-same-origin', { origin: 'same-origin' })
class SameOriginGateway {}

@Module({ controllers: [TlsController], providers: [DefaultGateway, SameOriginGateway] })
class AppModule {}

// A throwaway self-signed certificate for localhost, plus an encrypted copy of its key.
const openssl = Bun.which('openssl');
const dir = mkdtempSync(join(tmpdir(), 'bunavel-tls-'));

afterAll(() => rmSync(dir, { recursive: true, force: true }));
const run = (...args: string[]) =>
  openssl !== null && Bun.spawnSync([openssl, ...args], { cwd: dir }).exitCode === 0;
const haveCerts =
  run(
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    'key.pem',
    '-out',
    'cert.pem',
    '-days',
    '1',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=DNS:localhost,IP:127.0.0.1',
  ) && run('pkey', '-in', 'key.pem', '-aes256', '-passout', 'pass:s3cret', '-out', 'key.enc.pem');
const pem = (name: string) => readFileSync(join(dir, name), 'utf8');

async function serve(tls: ListenOptions) {
  const app = await Bunavel.create(AppModule);
  const server = await listenLocal(app, tls);

  return { app, server };
}

describe.skipIf(!haveCerts)('TLS (openssl available)', () => {
  test('serves HTTPS with Bun.file() key and cert; the client must trust the CA', async () => {
    const { app, server } = await serve({
      port: 0,
      tls: { key: Bun.file(join(dir, 'key.pem')), cert: Bun.file(join(dir, 'cert.pem')) },
    });

    try {
      expect(server.url.protocol).toBe('https:');
      const url = new URL('/tls/hello', server.url);
      const res = await fetch(url, { tls: { ca: pem('cert.pem') } });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ url: url.href });
      // Without the CA the self-signed certificate is refused...
      await expect(fetch(url)).rejects.toThrow();
      // ...unless verification is turned off.
      const insecure = await fetch(url, { tls: { rejectUnauthorized: false } });

      expect(insecure.status).toBe(200);
      // Plain HTTP on the TLS port gets no response.
      await expect(fetch(url.href.replace('https:', 'http:'))).rejects.toThrow();
    } finally {
      await app.close();
    }
  });

  test('accepts strings and Buffers, an encrypted key with a passphrase, and an SNI array', async () => {
    const ca = pem('cert.pem');
    const configs = [
      { key: pem('key.pem'), cert: Buffer.from(ca) },
      { key: Bun.file(join(dir, 'key.enc.pem')), cert: ca, passphrase: 's3cret' },
      [{ key: [pem('key.pem')], cert: [ca], serverName: 'localhost' }],
    ];

    for (const tls of configs) {
      const { app, server } = await serve({ port: 0, tls });

      try {
        const res = await fetch(new URL('/tls/hello', server.url), { tls: { ca } });

        expect(res.status).toBe(200);
      } finally {
        await app.close();
      }
    }
  });

  test('a wrong passphrase fails listen()', async () => {
    const app = await Bunavel.create(AppModule);

    try {
      await expect(
        app.listen({
          port: 0,
          tls: { key: pem('key.enc.pem'), cert: pem('cert.pem'), passphrase: 'wrong' },
        }),
      ).rejects.toThrow();
    } finally {
      await app.close();
    }
  });

  describe('WebSockets over wss://', () => {
    const connect = (url: URL, origin?: string) =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(url, {
          tls: { ca: pem('cert.pem') },
          headers: origin === undefined ? {} : { origin },
        });

        ws.onopen = () => resolve(ws);
        ws.onerror = () => reject(new Error('connection failed'));
      });

    const wss = (server: { url: URL }, path: string) => {
      const url = new URL(path, server.url);

      url.protocol = 'wss:';

      return url;
    };

    test("the default 'same-host' check accepts the page's own https origin", async () => {
      const { app, server } = await serve({
        port: 0,
        tls: { key: pem('key.pem'), cert: pem('cert.pem') },
      });
      const warn = console.warn;

      console.warn = () => {};

      try {
        const own = server.url.origin; // https://127.0.0.1:<port>, the Host the client sends
        const ws = await connect(wss(server, '/ws'), own);
        const reply = new Promise((r) => (ws.onmessage = (e) => r(JSON.parse(String(e.data)))));

        ws.send(JSON.stringify({ event: 'ping', data: 1 }));
        expect(await reply).toEqual({ event: 'ping', data: { pong: 1 } });
        ws.close();
        // No Origin (a non-browser client) is allowed; another site is not.
        (await connect(wss(server, '/ws'))).close();
        await expect(connect(wss(server, '/ws'), 'https://evil.example')).rejects.toThrow();
        const refused = await fetch(new URL('/ws', server.url), {
          tls: { ca: pem('cert.pem') },
          headers: { origin: 'https://evil.example' },
        });

        expect(refused.status).toBe(403);
      } finally {
        console.warn = warn;
        await app.close();
      }
    });

    test("'same-origin' works when bunavel terminates TLS itself (req.url is https)", async () => {
      const { app, server } = await serve({
        port: 0,
        tls: { key: pem('key.pem'), cert: pem('cert.pem') },
      });

      try {
        (await connect(wss(server, '/ws-same-origin'), server.url.origin)).close();
        await expect(
          connect(wss(server, '/ws-same-origin'), `http://${server.url.host}`),
        ).rejects.toThrow();
      } finally {
        await app.close();
      }
    });
  });
});

describe('listen({ tls }) validation', () => {
  // These fail before Bun.serve runs, so they need no certificate.
  const KEY = '-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n';
  const CERT = '-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----\n';
  const cases: Array<[string, unknown, RegExp]> = [
    // Bun alone would silently serve plain HTTP for these.
    ['unset env vars', { key: undefined, cert: undefined }, /tls\.key is missing/],
    ['an empty object', {}, /tls\.key is missing/],
    ['an empty array', [], /tls array is empty/],
    ['an empty key array', { key: [], cert: CERT }, /tls\.key is missing/],
    // Bun alone would start, then fail every handshake.
    ['a key without a cert', { key: KEY }, /tls\.cert is missing/],
    ['an SNI entry without a cert', [{ key: KEY, cert: CERT }, { key: KEY }], /tls\[1\]\.cert/],
    ['a path instead of contents', { key: './key.pem', cert: CERT }, /Bun\.file\(path\)/],
    ['a path inside an array', { key: KEY, cert: [CERT, 'cert.pem'] }, /tls\.cert .*PEM header/],
    ['a non-object entry', [null], /tls\[0\] must be an object/],
    // Bun's deprecated path options: refused, pointing at Bun.file().
    ['keyFile', { keyFile: './key.pem', cert: CERT }, /tls\.keyFile .*key: Bun\.file\(path\)/],
    ['certFile', [{ key: KEY, certFile: './c.pem' }], /tls\[0\]\.certFile .*cert: Bun\.file/],
    ['caFile', { key: KEY, cert: CERT, caFile: './ca.pem' }, /tls\.caFile .*ca: Bun\.file/],
    // An explicitly undefined deprecated option is ignored, not refused.
    ['keyFile: undefined', { key: KEY, keyFile: undefined }, /tls\.cert is missing/],
  ];

  for (const [name, tls, error] of cases) {
    test(`rejects ${name}`, async () => {
      const app = await Bunavel.create(AppModule);

      try {
        await expect(app.listen({ port: 0, tls: tls as never })).rejects.toThrow(error);
      } finally {
        await app.close();
      }
    });
  }

  test('tls: null or false means plain HTTP, like Bun', async () => {
    for (const tls of [null, false, undefined] as const) {
      const app = await Bunavel.create(AppModule);

      try {
        const server = await listenLocal(app, { tls });

        expect(server.url.protocol).toBe('http:');
        expect((await fetch(new URL('/tls/hello', server.url))).status).toBe(200);
      } finally {
        await app.close();
      }
    }
  });

  test('a bad tls config fails before any lifecycle hook runs', async () => {
    const calls: string[] = [];

    class Hooks {
      onModuleInit() {
        calls.push('init');
      }
      onApplicationBootstrap() {
        calls.push('bootstrap');
      }
    }
    @Module({ providers: [Hooks] })
    class HookedModule {}
    const app = await Bunavel.create(HookedModule);
    const before = [...calls]; // create() may already have run onModuleInit

    try {
      await expect(app.listen({ port: 0, tls: { key: KEY } })).rejects.toThrow(/cert is missing/);
      expect(calls).toEqual(before);
      expect(calls).not.toContain('bootstrap');
    } finally {
      await app.close();
    }
  });

  test('the error never echoes key material', async () => {
    const app = await Bunavel.create(AppModule);

    try {
      const secret = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ';
      const error = await app.listen({ port: 0, tls: { key: secret, cert: CERT } }).catch((e) => e);

      expect(String(error)).not.toContain(secret);
    } finally {
      await app.close();
    }
  });
});
