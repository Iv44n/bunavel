import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Module, Post, type Application, type Ctx } from 'bunavel';
import { IdempotencyModule, Idempotent } from 'bunavel/idempotency';
import { listenLocal } from './fixtures/listen';

// Chunked request bodies (no Content-Length) on a real server, against the fingerprint's limit.
let runs = 0;

@Controller('/b')
class Bodies {
  @Post('/stream')
  @Idempotent()
  async stream(ctx: Ctx<'/stream'>) {
    runs++;
    let n = 0;

    for await (const c of ctx.req.body!) n += c.byteLength;

    return { n };
  }
  @Post('/buffer')
  @Idempotent()
  async buffer(ctx: Ctx<'/buffer'>) {
    runs++;

    return { n: (await ctx.req.arrayBuffer()).byteLength };
  }
  @Post('/read')
  @Idempotent()
  async read(ctx: Ctx<'/read'>) {
    runs++;

    return { n: ((await ctx.readBody()) as string).length };
  }
  @Post('/form')
  @Idempotent()
  async form(ctx: Ctx<'/form'>) {
    runs++;

    return { size: ((await ctx.formData()).get('f') as File).size };
  }
}

let app: Application;
let base: string;

beforeAll(async () => {
  @Module({
    imports: [IdempotencyModule.forRoot({ maxRequestBodySize: 1024 * 1024 })],
    controllers: [Bodies],
  })
  class M {}
  app = await Bunavel.create(M);
  base = String((await listenLocal(app)).url).replace(/\/$/, '');
});
afterAll(() => app.close());

const chunked = (total: number) =>
  new ReadableStream<Uint8Array>({
    async start(c) {
      for (let i = 0; i < total; i += 65536) {
        c.enqueue(new Uint8Array(Math.min(65536, total - i)).fill(67));
        await Bun.sleep(1);
      }

      c.close();
    },
  });

const send = (
  path: string,
  key: string,
  body: ReadableStream<Uint8Array>,
  type = 'application/octet-stream',
) =>
  fetch(base + path, {
    method: 'POST',
    body,
    headers: { 'idempotency-key': key, 'content-type': type },
    signal: AbortSignal.timeout(5000),
    duplex: 'half',
  } as RequestInit);

const MiB = 1024 * 1024;

describe('chunked bodies and the fingerprint limit', () => {
  for (const path of ['/b/stream', '/b/buffer', '/b/read'])
    test(`3 MiB chunked over a 1 MiB limit with a key answers 413 without hanging (${path})`, async () => {
      runs = 0;
      const res = await send(path, `over${path}`, chunked(3 * MiB));

      expect(res.status).toBe(413);
      expect(((await res.json()) as { title: string }).title).toBe(
        'The request body is too large for an Idempotency-Key',
      );
      expect(runs).toBe(0);
    });

  test('without a key, the same upload reaches the handler whole', async () => {
    const res = await fetch(base + '/b/stream', {
      method: 'POST',
      body: chunked(3 * MiB),
      headers: { 'content-type': 'application/octet-stream' },
      signal: AbortSignal.timeout(5000),
      duplex: 'half',
    } as RequestInit);

    expect(await res.json()).toEqual({ n: 3 * MiB });
  });

  test('memory stays flat under oversized keyed uploads', async () => {
    Bun.gc(true);
    const before = process.memoryUsage.rss();
    const big = () =>
      new ReadableStream<Uint8Array>({
        async pull(c) {
          c.enqueue(new Uint8Array(MiB));
          await Bun.sleep(1);
        },
      });
    const results = await Promise.all(
      [1, 2, 3].map((i) => send('/b/stream', `flat${i}`, big()).then((r) => r.status)),
    );

    expect(results).toEqual([413, 413, 413]);
    expect(process.memoryUsage.rss() - before).toBeLessThan(64 * MiB);
  });

  test('under the limit: fingerprinted, stored and replayed', async () => {
    runs = 0;
    await (await send('/b/stream', 'under', chunked(MiB / 2))).arrayBuffer();
    const again = await send('/b/stream', 'under', chunked(MiB / 2));

    expect(again.headers.get('idempotent-replayed')).toBe('true');
    expect(await again.json()).toEqual({ n: MiB / 2 });
    expect(runs).toBe(1);
  });

  test('a chunked form over the limit answers 413 before it is parsed', async () => {
    runs = 0;
    const form = new FormData();

    form.append('f', new File([new Uint8Array(2 * MiB)], 'x.bin'));
    const encoded = new Response(form);
    const type = encoded.headers.get('content-type')!;
    const bytes = new Uint8Array(await encoded.arrayBuffer());
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += 65536) c.enqueue(bytes.subarray(i, i + 65536));

        c.close();
      },
    });
    const res = await send('/b/form', 'form', body, type);

    expect(res.status).toBe(413);
    expect(runs).toBe(0);
  });

  test('a chunked form is fingerprinted with its boundary as sent (case kept)', async () => {
    // The real parts use `Bnd`; a decoy inside a field uses `bnd`, which a lowercased
    // boundary would parse instead of the form the handler sees.
    const multipart = (file: string) => {
      const decoy =
        '\r\n--bnd\r\nContent-Disposition: form-data; name="f"; filename="d"\r\n\r\nD\r\n--bnd--';
      const text =
        `--Bnd\r\nContent-Disposition: form-data; name="note"\r\n\r\n${decoy}\r\n` +
        `--Bnd\r\nContent-Disposition: form-data; name="f"; filename="x.bin"\r\n\r\n${file}\r\n--Bnd--\r\n`;

      return new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(text));
          c.close();
        },
      });
    };

    const type = 'multipart/form-data; boundary=Bnd';

    runs = 0;
    const first = await send('/b/form', 'case', multipart('AAAA'), type);

    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ size: 4 });
    // Another file under the same key: a different request, not a replay of the decoy's hash.
    expect((await send('/b/form', 'case', multipart('BBBBBB'), type)).status).toBe(422);
    const same = await send('/b/form', 'case', multipart('AAAA'), type);

    expect(same.headers.get('idempotent-replayed')).toBe('true');
    expect(runs).toBe(1);
  });

  test('a chunked form with an uppercase boundary reaches the handler', async () => {
    const text =
      '--UPPER\r\nContent-Disposition: form-data; name="f"; filename="x.bin"\r\n\r\nAAA\r\n--UPPER--\r\n';
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(text));
        c.close();
      },
    });
    const res = await send('/b/form', 'upper', body, 'multipart/form-data; boundary=UPPER');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ size: 3 });
  });
});
