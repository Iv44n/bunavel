import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  NotFoundException,
  requestId,
  type Application,
  type Ctx,
  type RequestIdOptions,
} from 'bunavel';
import { listenLocal, serveLocal } from './fixtures/listen';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

@Controller('/r')
class R {
  @Get('/')
  index(ctx: Ctx<'/'>) {
    return { id: ctx.requestId };
  }

  @Get('/raw')
  raw() {
    return new Response('raw');
  }

  @Get('/async')
  async later(ctx: Ctx<'/async'>) {
    await Bun.sleep(1);

    return { id: ctx.requestId };
  }

  @Get('/missing')
  missing() {
    throw new NotFoundException();
  }

  @Get('/boom')
  boom() {
    throw new Error('boom');
  }
}

async function app(options?: RequestIdOptions): Promise<Application> {
  @Module({ controllers: [R] })
  class M {}
  const a = await Bunavel.create(M);

  a.onUnhandledError = () => {};

  return a.use(requestId(options));
}

describe('requestId()', () => {
  test('generates a UUIDv7, exposes it on ctx and echoes it', async () => {
    const a = await app();
    const res = await a.handle('/r');
    const id = res.headers.get('x-request-id');

    expect(id).toMatch(UUID_V7);
    expect(await res.json()).toEqual({ id });
    // Time-ordered: a later request sorts after an earlier one.
    const next = (await a.handle('/r')).headers.get('x-request-id')!;

    expect(next > id!).toBe(true);
  });

  test('reuses a valid incoming id', async () => {
    const a = await app();
    const res = await a.handle('/r', {
      headers: { 'x-request-id': 'Root=1-67891233-abc_def.ghi' },
    });

    expect(res.headers.get('x-request-id')).toBe('Root=1-67891233-abc_def.ghi');
    expect(await res.json()).toEqual({ id: 'Root=1-67891233-abc_def.ghi' });
  });

  test('replaces invalid or oversized incoming ids', async () => {
    const a = await app();

    for (const bad of ['', 'has space', 'quote"d', 'a'.repeat(129), 'new\\nline', 'semi;colon']) {
      const res = await a.handle('/r', { headers: { 'x-request-id': bad } });

      expect(res.headers.get('x-request-id')).toMatch(UUID_V7);
    }

    const ok = await a.handle('/r', { headers: { 'x-request-id': 'a'.repeat(128) } });

    expect(ok.headers.get('x-request-id')).toBe('a'.repeat(128));
  });

  test('trustIncoming: false always generates', async () => {
    const a = await app({ trustIncoming: false });
    const res = await a.handle('/r', { headers: { 'x-request-id': 'client-chosen' } });

    expect(res.headers.get('x-request-id')).toMatch(UUID_V7);
  });

  test('custom header, validator and generator', async () => {
    let n = 0;
    const a = await app({
      header: 'X-Correlation-Id',
      validate: (id) => id.startsWith('corr-'),
      generate: () => `gen-${++n}`,
    });
    const gen = await a.handle('/r', { headers: { 'x-correlation-id': 'nope' } });

    expect(gen.headers.get('x-correlation-id')).toBe('gen-1');
    expect(gen.headers.get('x-request-id')).toBeNull();
    const kept = await a.handle('/r', { headers: { 'x-correlation-id': 'corr-7' } });

    expect(kept.headers.get('x-correlation-id')).toBe('corr-7');
  });

  test('echoed on handler-built responses, async routes, errors and 404s', async () => {
    const a = await app();
    const h = { headers: { 'x-request-id': 'abc' } };

    for (const path of ['/r/raw', '/r/async', '/r/missing', '/r/boom', '/nowhere']) {
      const res = await a.handle(path, h);

      expect(res.headers.get('x-request-id')).toBe('abc');
    }

    expect((await a.handle('/r/boom', h)).status).toBe(500);
  });

  test('stays synchronous on a synchronous route', async () => {
    const a = await app();
    const route = a.routes()['/r']!.GET!;
    const req = Object.assign(new Request('http://localhost/r'), {
      params: {},
      cookies: new Bun.CookieMap(),
    });
    const out = route(req as never, { requestIP: () => null } as never);

    expect(out).toBeInstanceOf(Response);
    expect((out as Response).headers.get('x-request-id')).toMatch(UUID_V7);
  });

  test('copies responses with immutable headers', async () => {
    const upstream = serveLocal({
      fetch: () => new Response('upstream'),
    });

    try {
      @Module({})
      class M {}
      const a = await Bunavel.create(M);

      a.use(requestId());
      a.mount('/proxy', () => fetch(`http://127.0.0.1:${upstream.port}/`));
      const res = await a.handle('/proxy', { headers: { 'x-request-id': 'p1' } });

      expect(await res.text()).toBe('upstream');
      expect(res.headers.get('x-request-id')).toBe('p1');
    } finally {
      upstream.stop(true);
    }
  });
});

describe('ctx.header() on a Response the handler built', () => {
  @Controller('/h')
  class H {
    @Get('/')
    index(ctx: Ctx<'/'>) {
      ctx.header('set-cookie', 'ctx=1; Path=/');
      ctx.header('cache-control', 'no-store');
      ctx.header('x-own', 'from-ctx');
      const headers = new Headers({ 'x-own': 'from-response' });

      headers.append('set-cookie', 'own=1; Path=/');

      return new Response('h', { headers });
    }
  }

  test("adds Set-Cookie next to the Response's own; other headers never override it", async () => {
    @Module({ controllers: [H] })
    class M {}
    const a = await Bunavel.create(M);
    const res = await a.handle('/h');

    expect(res.headers.getSetCookie()).toEqual(['own=1; Path=/', 'ctx=1; Path=/']);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-own')).toBe('from-response');
  });
});

describe('requestId() on static files', () => {
  test('echoed on 200, 206 and 304 responses', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bunavel-reqid-'));

    try {
      writeFileSync(join(dir, 'a.txt'), 'hello world');
      @Module({})
      class M {}
      const a = await Bunavel.create(M);

      a.use(requestId());
      a.useStaticAssets(dir, { prefix: '/s' });
      const h = (extra: Record<string, string> = {}) => ({
        headers: { 'x-request-id': 'st-1', ...extra },
      });
      const ok = await a.handle('/s/a.txt', h());

      expect(ok.status).toBe(200);
      expect(ok.headers.get('x-request-id')).toBe('st-1');
      const etag = ok.headers.get('etag')!;
      const cached = await a.handle('/s/a.txt', h({ 'if-none-match': etag }));

      expect(cached.status).toBe(304);
      expect(cached.headers.get('x-request-id')).toBe('st-1');
      // Ranges are served by Bun itself, so only over a real socket.
      const server = await listenLocal(a);

      try {
        const partial = await fetch(new URL('/s/a.txt', server.url), h({ range: 'bytes=0-4' }));

        expect(partial.status).toBe(206);
        expect(await partial.text()).toBe('hello');
        expect(partial.headers.get('x-request-id')).toBe('st-1');
      } finally {
        await a.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
