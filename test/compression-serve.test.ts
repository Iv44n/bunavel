import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import zlib from 'node:zlib';
import {
  Bunavel,
  Controller,
  Module,
  Sse,
  type Application,
  type CompressionOptions,
} from 'bunavel';
import { jsCalls } from './fixtures/static-files';
import { listenLocal } from './fixtures/listen';

const base = mkdtempSync(join(tmpdir(), 'bunavel-compression-'));

afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;

const css = `body { color: red; }\n`.repeat(200);

function publicDir(): string {
  const dir = join(base, `pub-${++n}`);

  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'app.css'), css);
  writeFileSync(join(dir, 'app.js'), 'console.log("hello");\n'.repeat(200));
  // A precompressed sibling with recognisable content, newer than the file.
  writeFileSync(join(dir, 'app.js.br'), zlib.brotliCompressSync('PRECOMPRESSED'));
  writeFileSync(join(dir, 'tiny.txt'), 'tiny');
  // A stale sibling, older than its file, must be ignored.
  writeFileSync(join(dir, 'old.css'), css);
  writeFileSync(join(dir, 'old.css.gz'), Bun.gzipSync('STALE'));
  const past = new Date(Date.now() - 60_000);

  utimesSync(join(dir, 'old.css.gz'), past, past);

  return dir;
}

let release: () => void = () => {};

@Controller('/sse')
class Events {
  @Sse('/live', { keepAlive: false })
  async *live() {
    yield 'one';
    await new Promise<void>((resolve) => (release = resolve));
    yield 'two';
  }
}

async function serve(options?: CompressionOptions, dir?: string) {
  @Module({ controllers: [Events] })
  class M {}
  const app: Application = await Bunavel.create(M);

  app.useCompression(options);

  if (dir) app.useStaticAssets(dir, { prefix: '/static' });

  const server = await listenLocal(app);
  const at = (path: string, encoding = 'gzip, br, zstd') =>
    fetch(new URL(path, server.url), {
      headers: { 'accept-encoding': encoding },
      decompress: false,
    } as RequestInit);

  return { app, at };
}

const decode = (enc: string | null, bytes: Uint8Array<ArrayBuffer>): string =>
  enc === 'br'
    ? zlib.brotliDecompressSync(bytes).toString()
    : enc === 'gzip'
      ? new TextDecoder().decode(Bun.gunzipSync(bytes))
      : enc === 'zstd'
        ? new TextDecoder().decode(Bun.zstdDecompressSync(bytes))
        : new TextDecoder().decode(bytes);

describe('compression on a real server', () => {
  for (const enc of ['gzip', 'br', 'zstd'] as const) {
    test(`SSE stays live under ${enc}: each event is flushed as the source goes quiet`, async () => {
      const { app, at } = await serve();

      try {
        const res = await at('/sse/live', enc);

        expect(res.headers.get('content-encoding')).toBe(enc);
        expect(res.headers.get('content-type')).toBe('text/event-stream');
        const reader = res.body!.getReader();
        const z =
          enc === 'gzip'
            ? zlib.createGunzip()
            : enc === 'br'
              ? zlib.createBrotliDecompress()
              : zlib.createZstdDecompress();
        let text = '';

        z.on('data', (c: Buffer) => (text += c.toString()));

        // 'two' is only produced after the client has seen 'one': a buffered stream would hang.
        while (!text.includes('data: one')) {
          const { value, done } = await reader.read();

          if (done) throw new Error('stream ended early');

          z.write(value as Uint8Array<ArrayBuffer>);
          await Bun.sleep(5);
        }

        release();

        while (!text.includes('data: two')) {
          const { value, done } = await reader.read();

          if (done) break;

          z.write(value as Uint8Array<ArrayBuffer>);
          await Bun.sleep(5);
        }

        expect(text).toContain('data: two');
      } finally {
        await app.close();
      }
    });
  }

  test('sse: false leaves event streams alone', async () => {
    const { app, at } = await serve({ sse: false });

    try {
      const res = await at('/sse/live');

      expect(res.headers.get('content-encoding')).toBeNull();
      const reader = res.body!.getReader();

      expect(new TextDecoder().decode((await reader.read()).value)).toContain(':');
      void reader.cancel();
    } finally {
      release();
      await app.close();
    }
  });

  test('static files: precompressed siblings, then compressed once and cached', async () => {
    const { app, at } = await serve(undefined, publicDir());

    try {
      const pre = await at('/static/app.js', 'br, gzip');

      expect(pre.headers.get('content-encoding')).toBe('br');
      expect(pre.headers.get('content-type')).toContain('javascript');
      expect(pre.headers.get('vary')).toBe('Accept-Encoding');
      expect(pre.headers.get('etag')).toMatch(/^W\//);
      expect(decode('br', new Uint8Array(await pre.arrayBuffer()))).toBe('PRECOMPRESSED');
      // No br accepted: compressed from the file itself.
      const gz = await at('/static/app.js', 'gzip');

      expect(gz.headers.get('content-encoding')).toBe('gzip');
      expect(decode('gzip', new Uint8Array(await gz.arrayBuffer()))).toContain('console.log');

      for (let i = 0; i < 2; i++) {
        const res = await at('/static/app.css', 'zstd');

        expect(res.headers.get('content-encoding')).toBe('zstd');
        expect(decode('zstd', new Uint8Array(await res.arrayBuffer()))).toBe(css);
      }

      const stale = await at('/static/old.css', 'gzip');

      expect(decode('gzip', new Uint8Array(await stale.arrayBuffer()))).toBe(css);
      const tiny = await at('/static/tiny.txt');

      expect(tiny.headers.get('content-encoding')).toBeNull();
      expect(await tiny.text()).toBe('tiny');
      // 304s and ranges still work.
      const etag = (await at('/static/app.css', 'identity')).headers.get('etag')!;
      const cached = await fetch(new URL('/static/app.css', (await at('/')).url), {
        headers: { 'if-none-match': etag, 'accept-encoding': 'gzip' },
      });

      expect(cached.status).toBe(304);
      const part = await fetch(new URL('/static/app.css', cached.url), {
        headers: { range: 'bytes=0-3', 'accept-encoding': 'gzip' },
      });

      expect(part.status).toBe(206);
      expect(await part.text()).toBe('body');
    } finally {
      await app.close();
    }
  });

  test('static: false leaves static files to Bun natively, uncompressed', async () => {
    const { app, at } = await serve({ static: false }, publicDir());

    try {
      let res: Response | undefined;

      expect(await jsCalls(async () => void (res = await at('/static/app.css')))).toBe(0);
      expect(res!.headers.get('content-encoding')).toBeNull();
      expect(await res!.text()).toBe(css);
    } finally {
      await app.close();
    }
  });

  test('with static files compressed, they are served from JavaScript', async () => {
    const { app, at } = await serve(undefined, publicDir());

    try {
      expect(await jsCalls(async () => void (await at('/static/app.css')))).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });
});
