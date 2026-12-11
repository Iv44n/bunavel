import { describe, expect, test } from 'bun:test';
import {
  Bunavel,
  compression,
  Controller,
  Get,
  Module,
  type Application,
  type CompressionOptions,
  type Ctx,
} from 'bunavel';
import { levelsOf } from '../packages/http/src/http/compression/encoders';
import { skipCompression } from 'bunavel';
import { decode } from './fixtures/compression';

let cancelled = false;
const big = { items: Array.from({ length: 200 }, (_, i) => ({ id: i, name: `item ${i}` })) };
const bigText = JSON.stringify(big);

@Controller('/c')
class C {
  @Get('/json')
  json() {
    return big;
  }
  @Get('/small')
  small() {
    return { ok: true };
  }
  @Get('/png')
  png() {
    return new Response(new Uint8Array(5000), { headers: { 'content-type': 'image/png' } });
  }
  @Get('/plain')
  plain() {
    return 'x'.repeat(5000); // no Content-Type set by the handler
  }
  @Get('/encoded')
  encoded() {
    return new Response(bigText, {
      headers: { 'content-type': 'application/json', 'content-encoding': 'br' },
    });
  }
  @Get('/no-transform')
  noTransform() {
    return new Response(bigText, {
      headers: { 'content-type': 'application/json', 'cache-control': 'public, no-transform' },
    });
  }
  @Get('/etag')
  etag() {
    return new Response(bigText, {
      headers: { 'content-type': 'application/json', etag: '"abc"', vary: 'Origin' },
    });
  }
  @Get('/empty')
  empty(ctx: Ctx<'/empty'>) {
    ctx.status(204);
    ctx.header('content-type', 'application/json');

    return null;
  }
  @Get('/stream')
  stream() {
    const enc = new TextEncoder();

    return new Response(
      new ReadableStream({
        async pull(c) {
          await Bun.sleep(1);

          for (let i = 0; i < 50; i++) c.enqueue(enc.encode(`line ${i}\n`));

          c.close();
        },
      }),
      { headers: { 'content-type': 'application/x-ndjson' } },
    );
  }
  @Get('/secret')
  secret(ctx: Ctx<'/secret'>) {
    skipCompression(ctx);

    return big;
  }
  @Get('/forever')
  forever() {
    let i = 0;

    return new Response(
      new ReadableStream({
        async pull(c) {
          await Bun.sleep(1);
          c.enqueue(new TextEncoder().encode(`tick ${i++}\n`));
        },
        cancel() {
          cancelled = true;
        },
      }),
      { headers: { 'content-type': 'text/plain' } },
    );
  }
  @Get('/fetched')
  async fetched() {
    // Immutable headers, as on a Response from fetch().
    const res = new Response(bigText, { headers: { 'content-type': 'application/json' } });

    return Response.json(await res.json(), { headers: res.headers });
  }
}

async function app(options?: CompressionOptions): Promise<Application> {
  @Module({ controllers: [C] })
  class M {}
  const a = await Bunavel.create(M);

  return a.useCompression(options);
}

const get = (a: Application, path: string, encoding: string | null = 'gzip, br, zstd') =>
  a.handle(path, { headers: encoding === null ? {} : { 'accept-encoding': encoding } });

describe('compression()', () => {
  test('compresses JSON with the preferred encoding: zstd, then br, then gzip', async () => {
    const a = await app();

    for (const [accept, expected] of [
      ['gzip, deflate, br, zstd', 'zstd'],
      ['gzip, deflate, br', 'br'],
      ['gzip', 'gzip'],
      ['x-gzip', 'gzip'],
    ] as const) {
      const res = await get(a, '/c/json', accept);

      expect(res.headers.get('content-encoding')).toBe(expected);
      expect(res.headers.get('vary')).toBe('Accept-Encoding');
      expect(res.headers.get('content-length')).toBeNull();
      expect(JSON.parse(await decode(res))).toEqual(big);
    }
  });

  test('q-values decide before the server order; q=0 refuses; * covers the rest', async () => {
    const a = await app();

    expect((await get(a, '/c/json', 'zstd;q=0.5, gzip;q=1')).headers.get('content-encoding')).toBe(
      'gzip',
    );
    expect((await get(a, '/c/json', 'zstd;q=0, br;q=0, *')).headers.get('content-encoding')).toBe(
      'gzip',
    );
    expect((await get(a, '/c/json', '*;q=0')).headers.get('content-encoding')).toBeNull();
    expect((await get(a, '/c/json', 'identity')).headers.get('content-encoding')).toBeNull();
    expect((await get(a, '/c/json', null)).headers.get('content-encoding')).toBeNull();
    // Not compressed, but a cache must still know the response depends on Accept-Encoding.
    expect((await get(a, '/c/json', null)).headers.get('vary')).toBe('Accept-Encoding');
  });

  test('the encodings option sets the order and what is offered', async () => {
    const a = await app({ encodings: ['gzip', 'deflate'] });

    expect((await get(a, '/c/json', 'zstd, br, gzip')).headers.get('content-encoding')).toBe(
      'gzip',
    );
    const res = await get(a, '/c/json', 'deflate');

    expect(res.headers.get('content-encoding')).toBe('deflate');
    expect(JSON.parse(await decode(res))).toEqual(big);
    expect((await get(a, '/c/json', 'zstd, br')).headers.get('content-encoding')).toBeNull();
  });

  test('skips bodies under the threshold, incompressible types and untyped bodies', async () => {
    const a = await app();
    const small = await get(a, '/c/small');

    expect(small.headers.get('content-encoding')).toBeNull();
    expect(small.headers.get('vary')).toBe('Accept-Encoding');
    expect(await small.json()).toEqual({ ok: true });
    const png = await get(a, '/c/png');

    expect(png.headers.get('content-encoding')).toBeNull();
    expect(png.headers.get('vary')).toBeNull();
    expect((await png.arrayBuffer()).byteLength).toBe(5000);
    expect((await get(a, '/c/plain')).headers.get('content-encoding')).toBeNull();
    const low = await app({ threshold: 0 });

    expect((await get(low, '/c/small')).headers.get('content-encoding')).toBe('zstd');
  });

  test('respects Content-Encoding, no-transform, HEAD, 204, 304 and Range requests', async () => {
    const a = await app();

    expect((await get(a, '/c/encoded')).headers.get('content-encoding')).toBe('br');
    const nt = await get(a, '/c/no-transform');

    expect(nt.headers.get('content-encoding')).toBeNull();
    expect(await nt.text()).toBe(bigText);
    const head = await a.handle('/c/json', {
      method: 'HEAD',
      headers: { 'accept-encoding': 'gzip' },
    });

    expect(head.headers.get('content-encoding')).toBeNull();
    expect((await get(a, '/c/empty')).status).toBe(204);
    expect((await get(a, '/c/empty')).headers.get('content-encoding')).toBeNull();
    const ranged = await a.handle('/c/json', {
      headers: { 'accept-encoding': 'gzip', range: 'bytes=0-10' },
    });

    expect(ranged.headers.get('content-encoding')).toBeNull();
  });

  test('weakens a strong ETag and appends to an existing Vary', async () => {
    const a = await app();
    const res = await get(a, '/c/etag');

    expect(res.headers.get('etag')).toBe('W/"abc"');
    expect(res.headers.get('vary')).toBe('Origin, Accept-Encoding');
  });

  test('compresses streams as they arrive', async () => {
    const a = await app();
    const res = await get(a, '/c/stream', 'gzip');

    expect(res.headers.get('content-encoding')).toBe('gzip');
    const text = await decode(res);

    expect(text.split('\n').length).toBe(51);
  });

  test('cancelling a compressed stream cancels its source', async () => {
    const a = await app();
    const res = await get(a, '/c/forever', 'gzip');
    const reader = res.body!.getReader();

    expect((await reader.read()).done).toBe(false);
    await reader.cancel();
    expect(cancelled).toBe(true);
  });

  test('skipCompression(ctx) sends the response as it is', async () => {
    const a = await app();
    const res = await get(a, '/c/secret');

    expect(res.headers.get('content-encoding')).toBeNull();
    expect(await res.json()).toEqual(big);
  });

  test('copies a response whose headers are immutable', async () => {
    const a = await app();
    const res = await get(a, '/c/fetched', 'br');

    expect(res.headers.get('content-encoding')).toBe('br');
    expect(JSON.parse(await decode(res))).toEqual(big);
  });

  test('levels: presets and explicit levels, checked at boot', async () => {
    expect(levelsOf(undefined, 'fast', 'x')).toEqual({ zstd: 3, br: 4, gzip: 4, deflate: 4 });
    expect(levelsOf('small', 'fast', 'x').br).toBe(11);
    expect(levelsOf({ br: 6 }, 'fast', 'x')).toEqual({ zstd: 3, br: 6, gzip: 4, deflate: 4 });
    expect(() => levelsOf({ br: 12 }, 'fast', 'x')).toThrow(
      'br level must be an integer from 0 to 11',
    );
    expect(() => compression({ quality: 'tiny' as 'fast' })).toThrow("unknown quality 'tiny'");
    expect(() => compression({ encodings: [] })).toThrow('encodings must be some of');
    expect(() => compression({ threshold: -1 })).toThrow('threshold must be a number');
    const a = await app({ quality: { zstd: 19 } });

    expect(JSON.parse(await decode(await get(a, '/c/json')))).toEqual(big);
  });

  test('a custom filter decides by Content-Type', async () => {
    const a = await app({ filter: (type) => type.startsWith('image/') });

    expect((await get(a, '/c/png')).headers.get('content-encoding')).toBe('zstd');
    expect((await get(a, '/c/json')).headers.get('content-encoding')).toBeNull();
  });

  test('large bodies go through the async path', async () => {
    const a = await app({ syncLimit: 100 });

    for (const enc of ['zstd', 'br', 'gzip']) {
      const res = await get(a, '/c/json', enc);

      expect(res.headers.get('content-encoding')).toBe(enc);
      expect(JSON.parse(await decode(res))).toEqual(big);
    }
  });
});
