import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Module, Post, type Ctx } from 'bunavel';
import { ResilienceModule, Retry } from 'bunavel/resilience';
import {
  canonical,
  IdempotencyModule,
  Idempotent,
  MemoryIdempotencyStore,
} from 'bunavel/idempotency';
import { cleanup, make, post, send, t } from './fixtures/idempotency-app';

afterEach(cleanup);

const form = (values: string[], file?: string) => {
  const f = new FormData();

  for (const v of values) f.append('a', v);

  if (file !== undefined) f.append('f', new File([file], 'x.bin'));

  return f;
};

describe('idempotency fingerprints', () => {
  test('every value of a repeated form field counts, in order', async () => {
    const app = await make();

    expect((await send(app, '/pay/text', 'f', form(['1', '2']))).status).toBe(200);
    expect((await send(app, '/pay/text', 'f', form(['9', '2']))).status).toBe(422);
    expect((await send(app, '/pay/text', 'f', form(['2', '1']))).status).toBe(422);
    const same = await send(app, '/pay/text', 'f', form(['1', '2']));

    // A new multipart boundary, the same fields: the same request.
    expect(same.headers.get('idempotent-replayed')).toBe('true');
  });

  test('files count by content, not just size', async () => {
    const app = await make();

    await send(app, '/pay/text', 'f', form(['1'], 'AAAA'));
    expect((await send(app, '/pay/text', 'f', form(['1'], 'BBBB'))).status).toBe(422);
  });

  test('urlencoded repeats and binary bodies', async () => {
    const app = await make();
    const url = { 'content-type': 'application/x-www-form-urlencoded' };

    await send(app, '/pay/text', 'u', 'a=1&a=2', url);
    expect((await send(app, '/pay/text', 'u', 'a=7&a=2', url)).status).toBe(422);
    const bin = { 'content-type': 'application/octet-stream' };

    await send(app, '/pay/text', 'b', new Uint8Array([0xff, 1, 2]), bin);
    expect((await send(app, '/pay/text', 'b', new Uint8Array([0xfe, 1, 2]), bin)).status).toBe(422);
    const same = await send(app, '/pay/text', 'b', new Uint8Array([0xff, 1, 2]), bin);

    expect(same.headers.get('idempotent-replayed')).toBe('true');
  });

  test('the body stays readable for a handler reading ctx.req directly', async () => {
    const app = await make();
    const text = { 'content-type': 'text/plain' };

    expect(await (await send(app, '/pay/raw', 'r', 'hello', text)).json()).toEqual({
      text: 'hello',
    });
    const json = { 'content-type': 'application/json' };

    expect(await (await send(app, '/pay/raw', 'j', '{"a":1}', json)).json()).toEqual({
      text: '{"a":1}',
    });
  });

  test('keyed or not, double reads of the body behave the same', async () => {
    @Controller('/s')
    class Shared {
      @Post('/parsed-then-raw')
      @Idempotent()
      async a(ctx: Ctx<'/parsed-then-raw'>) {
        const body = await ctx.readBody();
        const raw = await ctx.req.text().catch((e: Error) => `ERR ${e.name}`);

        return { body, raw, cached: ctx.bodyCached };
      }
      @Post('/raw-then-parsed')
      @Idempotent()
      async b(ctx: Ctx<'/raw-then-parsed'>) {
        const raw = await ctx.req.text();
        const body = await ctx.readBody().catch((e: Error) => `ERR ${e.name}`);

        return { body, raw };
      }
    }
    @Module({ imports: [IdempotencyModule.forRoot()], controllers: [Shared] })
    class M {}
    const app = await Bunavel.create(M);
    let n = 0;
    const call = (path: string, key: boolean) =>
      app
        .handle(path, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(key ? { 'idempotency-key': `k${n++}` } : {}),
          },
          body: '{"b":1,"a":2}',
        })
        .then((r) => r.json());

    try {
      for (const path of ['/s/parsed-then-raw', '/s/raw-then-parsed'])
        expect(await call(path, true)).toEqual(await call(path, false));

      expect(await call('/s/parsed-then-raw', true)).toEqual({
        body: { b: 1, a: 2 },
        raw: 'ERR TypeError',
        cached: true,
      });
      expect(await call('/s/raw-then-parsed', true)).toEqual({
        body: 'ERR BodyConsumedError',
        raw: '{"b":1,"a":2}',
      });
    } finally {
      await app.close();
    }
  });

  test('@Retry knows a keyed handler that read ctx.req directly cannot run again', async () => {
    class Upstream extends Error {}
    let runs = 0;

    @Controller('/r')
    class Retried {
      @Post('/')
      @Idempotent()
      @Retry({ attempts: 3, backoff: () => 1, idempotent: true })
      async raw(ctx: Ctx<'/'>) {
        await ctx.req.json();
        runs++;
        throw new Upstream('upstream down');
      }
    }
    @Module({
      imports: [
        IdempotencyModule.forRoot(),
        ResilienceModule.forRoot({ logger: { log: () => {}, warn: () => {} } }),
      ],
      controllers: [Retried],
    })
    class M {}
    const app = await Bunavel.create(M);
    const errors: unknown[] = [];

    app.onUnhandledError = (e: unknown) => void errors.push(e);

    try {
      const res = await app.handle('/r', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': 'r1' },
        body: '{"a":1}',
      });

      expect(res.status).toBe(500);
      expect(runs).toBe(1);
      expect(errors.map((e) => (e as Error).message)).toEqual(['upstream down']);
    } finally {
      await app.close();
    }
  });

  test('fingerprint: false never replays across routes', async () => {
    const app = await make();

    await post(app, '/pay/a', 'x');
    expect(await (await post(app, '/pay/b', 'x')).json()).toEqual({ route: 'b', run: 2 });
  });

  test('a keyed body over maxRequestBodySize answers 413, without running', async () => {
    const app = await make({ maxRequestBodySize: 16 });
    const res = await post(app, '/pay/text', 'o', { pad: 'y'.repeat(100) });

    expect(res.status).toBe(413);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(t.runs).toBe(0);
    // Without a key, the body limit is the route's own business.
    expect((await post(app, '/pay/text', undefined, { pad: 'y'.repeat(100) })).status).toBe(200);
  });

  test('canonical(): sorted keys, tagged dates, bytes, maps and sets; other classes throw', () => {
    expect(canonical({ b: 1, a: [1, { d: 2, c: 3 }] })).toBe('{"a":[1,{"c":3,"d":2}],"b":1}');
    expect(canonical(new Date(0))).toBe('{"$date":"1970-01-01T00:00:00.000Z"}');
    expect(canonical(new Uint8Array([1, 2]))).toBe(canonical(new Uint8Array([1, 2]).buffer));
    expect(canonical(new Uint8Array([1, 2]))).not.toBe(canonical(new Uint8Array([1, 3])));
    expect(
      canonical(
        new Map([
          ['b', 1],
          ['a', 2],
        ]),
      ),
    ).toBe(
      canonical(
        new Map([
          ['a', 2],
          ['b', 1],
        ]),
      ),
    );
    expect(canonical(new Set([2, 1]))).toBe(canonical(new Set([1, 2])));
    expect(canonical(10n)).toBe('{"$bigint":"10"}');
    expect(() => canonical(new (class Point {})())).toThrow("can't fingerprint a Point");
  });
});

describe('the memory store', () => {
  test('never evicts a pending claim', async () => {
    const s = new MemoryIdempotencyStore({ maxKeys: 2, sweepInterval: 0 });

    for (const k of ['A', 'B', 'C']) expect((await s.claim(k, 'f', 60_000)).claimed).toBe(true);

    expect((await s.claim('A', 'f', 60_000)).claimed).toBe(false);
  });

  test('finished responses go least recently used first, by count and by bytes', async () => {
    const s = new MemoryIdempotencyStore({ maxKeys: 2, maxBytes: 1000, sweepInterval: 0 });

    const done = async (k: string, size: number) => {
      const c = (await s.claim(k, 'f', 60_000)) as { token: string };

      await s.complete(
        k,
        c.token,
        { status: 200, headers: [], body: new Uint8Array(size) },
        60_000,
      );
    };

    await done('a', 10);
    await done('b', 10);
    await s.get('a'); // a is the most recently used now
    await done('c', 10);
    expect(await s.get('b')).toBeUndefined();
    await done('d', 990); // over maxBytes with a: a goes too
    expect(await s.get('a')).toBeUndefined();
    expect(await s.get('d')).toBeDefined();
  });

  test('stays bounded over many keys, keeping a key read between writes', async () => {
    const s = new MemoryIdempotencyStore({ maxKeys: 50, sweepInterval: 0 });

    const done = async (k: string) => {
      const c = (await s.claim(k, 'f', 60_000)) as { token: string };

      await s.complete(k, c.token, { status: 200, headers: [], body: new Uint8Array(1) }, 60_000);
    };

    await done('hot');

    for (let i = 0; i < 5000; i++) {
      await done(`k${i}`);

      if (i % 10 === 0) await s.get('hot');
    }

    expect(s.size).toBe(50);
    expect(await s.get('hot')).toBeDefined();
    expect(await s.get('k0')).toBeUndefined();
    expect(await s.get('k4999')).toBeDefined();
  });

  test('a key swept or expired while queued is not evicted twice', async () => {
    const s = new MemoryIdempotencyStore({ maxKeys: 2, sweepInterval: 0 });

    const done = async (k: string, ttl: number) => {
      const c = (await s.claim(k, 'f', 60_000)) as { token: string };

      await s.complete(k, c.token, { status: 200, headers: [], body: new Uint8Array(1) }, ttl);
    };

    await done('short', 5);
    await done('b', 60_000);
    await Bun.sleep(10);
    s.sweep();
    await done('c', 60_000);
    // 'short' went with the sweep: 'b' and 'c' both fit.
    expect(await s.get('b')).toBeDefined();
    expect(await s.get('c')).toBeDefined();
    expect(s.size).toBe(2);
  });

  test('expired keys are swept', async () => {
    const s = new MemoryIdempotencyStore({ sweepInterval: 0 });

    await s.claim('x', 'f', 10);
    await Bun.sleep(20);
    s.sweep();
    expect(s.size).toBe(0);
    await s.close();
  });
});
