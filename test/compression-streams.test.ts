import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import zlib from 'node:zlib';
import { Bunavel, Controller, Get, Module } from 'bunavel';
import { compressedStream } from '../packages/http/src/http/compression/body';
import { levelsOf, type StreamCompressor } from '../packages/http/src/http/compression/encoders';
import { negotiator } from '../packages/http/src/http/compression/negotiate';
import { StaticCompression } from '../packages/http/src/http/compression/static-compression';
import { compressible } from 'bunavel';
import { decode } from './fixtures/compression';

describe('streams that are always ready', () => {
  /** Reads the compressed body until the first bytes, counting what the source made by then. */
  async function firstBytes(make: (count: (n: number) => void) => Response) {
    let produced = 0;

    @Controller('/r')
    class R {
      @Get('/')
      ready() {
        return make((n) => (produced += n));
      }
    }
    @Module({ controllers: [R] })
    class M {}
    const a = (await Bunavel.create(M)).useCompression();
    const rss = process.memoryUsage.rss();
    const res = await a.handle('/r', { headers: { 'accept-encoding': 'gzip' } });
    const reader = res.body!.getReader();
    const first = await reader.read();
    const at = produced;

    await reader.cancel();

    return { res, first, at, grew: process.memoryUsage.rss() - rss };
  }

  const chunk = new Uint8Array(64 * 1024).fill(97);

  test('an endless stream that is always ready sends early, without buffering', async () => {
    const { res, first, at, grew } = await firstBytes(
      (count) =>
        new Response(
          new ReadableStream({
            pull(c) {
              count(chunk.byteLength);
              c.enqueue(chunk);
            },
          }),
          { headers: { 'content-type': 'text/plain' } },
        ),
    );

    expect(res.headers.get('content-encoding')).toBe('gzip');
    expect(first.done).toBe(false);
    // 256 KiB read before deciding, then a 64 KiB flush at most, plus the stream's queue.
    expect(at).toBeLessThan(2 * 1024 * 1024);
    expect(grew).toBeLessThan(64 * 1024 * 1024);
  });

  test('an async generator that never waits is compressed as a stream too', async () => {
    const { first, at } = await firstBytes((count) => {
      async function* lines() {
        for (;;) {
          count(chunk.byteLength);
          yield chunk;
        }
      }

      return new Response(lines() as unknown as ReadableStream, {
        headers: { 'content-type': 'text/plain' },
      });
    });

    expect(first.done).toBe(false);
    expect(at).toBeLessThan(2 * 1024 * 1024);
  });

  test('a finite always-ready stream past 256 KiB still decodes whole', async () => {
    const total = 20;
    let i = 0;

    @Controller('/f')
    class F {
      @Get('/')
      finite() {
        return new Response(
          new ReadableStream({
            pull(c) {
              if (i++ === total) c.close();
              else c.enqueue(chunk);
            },
          }),
          { headers: { 'content-type': 'text/plain' } },
        );
      }
    }
    @Module({ controllers: [F] })
    class M {}
    const a = (await Bunavel.create(M)).useCompression();
    const res = await a.handle('/f', { headers: { 'accept-encoding': 'zstd' } });

    expect((await decode(res)).length).toBe(total * chunk.byteLength);
  });
});

describe('static compression cache', () => {
  test('answers at once, fills the small-level cache in the background, two jobs at a time', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bunavel-static-cache-'));

    try {
      const sc = new StaticCompression({
        precompressed: false,
        cache: true,
        cacheSize: 1 << 20,
        maxFileSize: 1 << 20,
        levels: levelsOf('small', 'small', 'x'),
      });
      const files = Array.from({ length: 5 }, (_, i) => {
        const file = join(dir, `f${i}.css`);

        writeFileSync(file, 'a { color: red }\n'.repeat(500));
        const st = Bun.file(file);

        return { file, size: st.size, mtimeMs: st.lastModified };
      });

      for (const f of files) expect(sc.encoded(f, ['br'])).toBeUndefined();

      // Asking again while a job is queued doesn't queue another.
      expect(sc.encoded(files[0]!, ['br'])).toBeUndefined();
      const state = sc as unknown as { active: number; queue: unknown[] };

      expect(state.active).toBeLessThanOrEqual(2);
      expect(state.active + state.queue.length).toBe(5);
      await sc.idle();

      for (const f of files) {
        const hit = sc.encoded(f, ['br'])!;

        expect(hit.encoding).toBe('br');
        expect(zlib.brotliDecompressSync(hit.body as Uint8Array).toString()).toContain('color');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('static compression cache: what is not compressed again', () => {
  function setup(cacheSize: number) {
    const dir = mkdtempSync(join(tmpdir(), 'bunavel-static-uncacheable-'));
    const file = join(dir, 'big.txt');

    // Random hex compresses to about half: bigger than a tiny cache.
    writeFileSync(
      file,
      Buffer.from(crypto.getRandomValues(new Uint8Array(20_000))).toString('hex'),
    );
    const st = Bun.file(file);
    const f = { file, size: st.size, mtimeMs: st.lastModified };
    const sc = new StaticCompression({
      precompressed: false,
      cache: true,
      cacheSize,
      maxFileSize: 1 << 20,
      levels: levelsOf('small', 'small', 'x'),
    });
    const state = sc as unknown as { queue: unknown[]; active: number };

    return { dir, f, sc, state };
  }

  test('a body too big for the cache is remembered, not recompressed per request', async () => {
    const { dir, f, sc, state } = setup(1000);

    try {
      expect(sc.encoded(f, ['br'])).toBeUndefined();
      await sc.idle();
      expect(sc.encoded(f, ['br'])).toBeUndefined();
      expect(state.active + state.queue.length).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('cacheSize 0 never schedules a job', () => {
    const { dir, f, sc, state } = setup(0);

    try {
      expect(sc.encoded(f, ['zstd'])).toBeUndefined();
      expect(state.active + state.queue.length).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an evicted entry waits out a cooldown before it is compressed again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bunavel-static-evict-'));

    try {
      const make = (name: string) => {
        const file = join(dir, name);

        writeFileSync(file, `${name} `.repeat(4000));
        const st = Bun.file(file);

        return { file, size: st.size, mtimeMs: st.lastModified };
      };

      const [a, b] = [make('a.txt'), make('b.txt')];
      const sc = new StaticCompression({
        precompressed: false,
        cache: true,
        cacheSize: 1 << 20,
        maxFileSize: 1 << 20,
        levels: levelsOf('small', 'small', 'x'),
      });
      const state = sc as unknown as { queue: unknown[]; active: number };

      sc.encoded(a, ['br']);
      await sc.idle();
      const cached = sc.encoded(a, ['br'])!;

      // Room for exactly one of the two bodies.
      (sc as unknown as { options: { cacheSize: number } }).options.cacheSize = (
        cached.body as Uint8Array
      ).byteLength;
      sc.encoded(b, ['br']); // evicts a
      await sc.idle();
      expect(sc.encoded(a, ['br'])).toBeUndefined();
      expect(state.active + state.queue.length).toBe(0); // cooling down: no new job
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a failing compressor is reported, once, and that version is not retried', async () => {
    const { dir, f, sc, state } = setup(1 << 20);
    const warn = console.warn;
    const warnings: unknown[][] = [];

    console.warn = (...args: unknown[]) => void warnings.push(args);

    try {
      // An invalid level makes the compressor throw.
      (sc as unknown as { options: { levels: Record<string, number> } }).options.levels = {
        ...levelsOf('small', 'small', 'x'),
        zstd: 99,
      };
      sc.encoded(f, ['zstd']);
      await sc.idle();
      sc.encoded(f, ['zstd']);
      await sc.idle();
      expect(warnings.length).toBe(1);
      expect(String(warnings[0]![0])).toContain(`couldn't compress ${f.file} (zstd)`);
      expect(state.active + state.queue.length).toBe(0);
    } finally {
      console.warn = warn;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a compressor error', () => {
  test('errors the stream, cancels the source and frees the compressor', async () => {
    let cancelled: unknown;
    let destroyed = false;
    const fake = new EventEmitter() as EventEmitter & Record<string, unknown>;

    fake.write = (_chunk: unknown, cb: (e?: Error) => void) => {
      queueMicrotask(() => fake.emit('error', new Error('compressor broke')));
      cb();

      return true;
    };

    fake.flush = (cb: () => void) => cb();

    fake.end = () => {};

    fake.destroy = () => void (destroyed = true);
    const source = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(new Uint8Array(10));
      },
      cancel(reason) {
        cancelled = reason;
      },
    });
    const reader = source.getReader();
    const out = compressedStream(
      { whole: false, head: [], reader: reader as never },
      fake as unknown as StreamCompressor,
    );

    await expect(new Response(out).arrayBuffer()).rejects.toThrow('compressor broke');
    expect(destroyed).toBe(true);
    expect(String(cancelled)).toContain('compressor broke');
  });
});

describe('Accept-Encoding negotiation', () => {
  test('parses q-values and memoizes per header', () => {
    const n = negotiator(['zstd', 'br', 'gzip']);

    expect(n('br;q=0.9, gzip;q=0.9, zstd;q=0.1')).toEqual(['br', 'gzip', 'zstd']);
    expect(n('GZIP;Q=0.5, BR')).toEqual(['br', 'gzip']);
    expect(n('gzip;q=abc')).toEqual([]);
    expect(n('')).toEqual([]);
    expect(n(null)).toEqual([]);
    expect(n('br, br;q=0')).toEqual(['br']);
    expect(n('br')).toBe(n('br'));
  });

  test('compressible() covers text formats, not media or archives', () => {
    for (const t of [
      'text/html; charset=utf-8',
      'application/json',
      'application/problem+json',
      'application/javascript',
      'image/svg+xml',
      'application/wasm',
      'text/event-stream',
      'font/ttf',
    ])
      expect(compressible(t)).toBe(true);

    for (const t of ['image/png', 'video/mp4', 'application/zip', 'font/woff2', 'application/gzip'])
      expect(compressible(t)).toBe(false);
  });
});
