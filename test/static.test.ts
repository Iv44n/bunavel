import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bunavel, Controller, Get, Module, Post, type MiddlewareConsumer } from 'bunavel';
import { parseRange } from '../packages/http/src/http/static';

const base = mkdtempSync(join(tmpdir(), 'bunavel-static-'));
const pub = join(base, 'public');
mkdirSync(join(pub, 'docs'), { recursive: true });
mkdirSync(join(pub, 'empty'));
writeFileSync(join(pub, 'app.js'), 'console.log(1)');
writeFileSync(join(pub, 'a b.txt'), 'spaced');
writeFileSync(join(pub, 'docs', 'index.html'), '<h1>docs</h1>');
writeFileSync(join(base, 'secret.txt'), 'secret');
symlinkSync(join(base, 'secret.txt'), join(pub, 'escape.txt'));
mkdirSync(join(pub, 'trap'));
symlinkSync(join(base, 'secret.txt'), join(pub, 'trap', 'index.html'));
writeFileSync(join(pub, '.env'), 'TOKEN=1');
symlinkSync(join(pub, '.env'), join(pub, 'visible-link'));
writeFileSync(join(pub, 'logo@2x.png'), 'png');
writeFileSync(join(pub, 'report (1).txt'), 'report');
mkdirSync(join(pub, 'private'));
writeFileSync(join(pub, 'private', 'secret.txt'), 'private');
writeFileSync(join(pub, 'data.abc'), '{}');
symlinkSync(join(pub, 'data.abc'), join(pub, 'data.json'));
mkdirSync(join(pub, '.git'));
writeFileSync(join(pub, '.git', 'config'), 'git');
afterAll(() => rmSync(base, { recursive: true, force: true }));

@Controller('/static')
class Api {
  @Get('/api')
  api() {
    return 'controller';
  }
}

@Module({ controllers: [Api] })
class AppModule {
  configure(c: MiddlewareConsumer) {
    c.apply(() => new Response('middleware', { status: 418 })).forRoutes('/never');
  }
}

async function create(native?: boolean) {
  const app = await Bunavel.create(AppModule);
  app.useStaticAssets(pub, { prefix: '/static', native });
  return app;
}

/** Raw request line, so '..' and escapes reach the server as written. */
function raw(port: number, target: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    let buf = '';
    void Bun.connect({
      hostname: '127.0.0.1',
      port,
      socket: {
        open: (s) =>
          void s.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`),
        data: (_s, d) => void (buf += d.toString()),
        close: () => {
          const [head, ...rest] = buf.split('\r\n\r\n');
          resolve({ status: Number(head!.split(' ')[1]), body: rest.join('\r\n\r\n') });
        },
        error: (_s, e) => reject(e),
      },
    });
  });
}

describe('useStaticAssets', () => {
  test('serves files with Content-Type, ETag and 304s; routes take precedence (native: false)', async () => {
    const app = await create(false);
    const server = await app.listen({ port: 0 });
    try {
      const res = await fetch(new URL('/static/app.js', server.url));
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('javascript');
      expect(await res.text()).toBe('console.log(1)');
      const etag = res.headers.get('etag')!;
      const again = await fetch(new URL('/static/app.js', server.url), {
        headers: { 'if-none-match': etag },
      });
      expect(again.status).toBe(304);
      expect(await (await fetch(new URL('/static/api', server.url))).text()).toBe('controller');
    } finally {
      await app.close();
    }
  });

  test('app.handle() serves the same as the live server, path by path', async () => {
    const live = await create();
    const server = await live.listen({ port: 0 });
    const inProcess = await create();
    try {
      for (const path of [
        '/static/app.js',
        '/static/a%20b.txt',
        '/static/docs/',
        '/static/missing.js',
        '/static/docs%2Findex.html',
        '/static/%61pp.js',
        '/static//app.js',
        '/static/empty/',
        '/static/api',
      ]) {
        const real = await raw(server.port!, path);
        // app.handle() takes a URL, which resolves '..' itself; send the same raw target.
        const mine = await inProcess.handle(new Request(`http://localhost${path}`));
        const body = await mine.text();
        expect({ path, status: mine.status, body: mine.status === 200 ? body : '' }).toEqual({
          path,
          status: real.status,
          body: real.status === 200 ? real.body : '',
        });
      }
    } finally {
      await live.close();
    }
  });

  test('nothing outside the directory is served on the live server', async () => {
    // (app.handle() takes a URL, which has already resolved them.)
    const app = await create();
    const server = await app.listen({ port: 0 });
    try {
      // Nothing outside the directory, however the path is spelled ('/static/docs/../app.js'
      // is just /static/app.js).
      for (const target of [
        '/static/../secret.txt',
        '/static/%2e%2e/secret.txt',
        '/static/docs/%2e%2e/%2e%2e/secret.txt',
        '/static/docs/..%5c..%5csecret.txt',
      ]) {
        const res = await raw(server.port!, target);
        expect({ target, body: res.body }).not.toEqual({ target, body: 'secret' });
        expect({ target, ok: res.status === 200 }).toEqual({ target, ok: false });
      }
    } finally {
      await app.close();
    }
  });

  test('a directory without a trailing slash redirects', async () => {
    const app = await create();
    const res = await app.handle('/static/docs');
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('/static/docs/');
  });

  test('symlinks cannot lead out of the directory, index.html included', async () => {
    const app = await create();
    expect((await app.handle('/static/escape.txt')).status).toBe(404);
    expect((await app.handle('/static/trap/')).status).toBe(404);
  });

  test('dotfiles are never served', async () => {
    const app = await create();
    for (const p of ['/static/.env', '/static/.git/config', '/static/%2eenv']) {
      expect({ p, status: (await app.handle(p)).status }).toEqual({ p, status: 404 });
    }
  });

  test('only GET and HEAD; other methods and misses get the app 404 and its middleware', async () => {
    const app = await create();
    const post = await app.handle('/static/app.js', { method: 'POST' });
    expect(post.status).toBe(404);
    expect(await post.json()).toEqual({ statusCode: 404, message: 'Not Found' });
    expect((await app.handle('/static/app.js', { method: 'HEAD' })).status).toBe(200);
    expect((await app.handle('/static/app.js/')).status).toBe(404); // a file has no trailing slash
  });

  test('304 for If-None-Match and If-Modified-Since; Range is honoured live (native: false)', async () => {
    const app = await create(false);
    const first = await app.handle('/static/app.js');
    const etag = first.headers.get('etag')!;
    const modified = first.headers.get('last-modified')!;
    expect(etag).toMatch(/^W\/"/);
    expect(
      (await app.handle('/static/app.js', { headers: { 'if-none-match': etag } })).status,
    ).toBe(304);
    expect(
      (await app.handle('/static/app.js', { headers: { 'if-modified-since': modified } })).status,
    ).toBe(304);
    const server = await app.listen({ port: 0 });
    try {
      const part = await fetch(new URL('/static/app.js', server.url), {
        headers: { range: 'bytes=0-6' },
      });
      expect(part.status).toBe(206);
      expect(await part.text()).toBe('console');
    } finally {
      await app.close();
    }
  });

  test('a dotfile reached through a symlink is refused', async () => {
    const app = await create();
    expect((await app.handle('/static/visible-link')).status).toBe(404);
  });

  test('percent-encoded names serve the file (as encodeURIComponent writes them)', async () => {
    const app = await create();
    for (const p of [
      '/static/logo%402x.png',
      '/static/logo@2x.png',
      '/static/report%20%281%29.txt',
    ]) {
      expect({ p, status: (await app.handle(p)).status }).toEqual({ p, status: 200 });
    }
  });

  test('no Host header is a 404, not a 500', async () => {
    // No middleware here: path-targeted middleware would refuse the request earlier.
    @Module({})
    class Plain {}
    const app = await Bunavel.create(Plain);
    app.useStaticAssets(pub, { prefix: '/static' });
    const server = await app.listen({ port: 0 });
    try {
      const status = await new Promise<number>((resolve) => {
        let buf = '';
        void Bun.connect({
          hostname: '127.0.0.1',
          port: server.port!,
          socket: {
            open: (s) => void s.write('GET /static/missing HTTP/1.0\r\n\r\n'),
            data: (_s, d) => void (buf += d.toString()),
            close: () => resolve(Number(buf.split(' ')[1])),
          },
        });
      });
      expect(status).toBe(404);
      expect(await raw(server.port!, '/static/app.js').then((r) => r.status)).toBe(200);
    } finally {
      await app.close();
    }
  });

  test('a directory created after boot is served (a failed lookup is not cached)', async () => {
    const late = join(base, 'late');
    const app = await Bunavel.create(AppModule);
    mkdirSync(late);
    app.useStaticAssets(late, { prefix: '/late' });
    rmSync(late, { recursive: true });
    expect((await app.handle('/late/x.txt')).status).toBe(404);
    mkdirSync(late);
    writeFileSync(join(late, 'x.txt'), 'x');
    expect(await (await app.handle('/late/x.txt')).text()).toBe('x');
  });

  test('the bare prefix redirects to the directory', async () => {
    const app = await create();
    const res = await app.handle('/static?v=2');
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('/static/?v=2');
  });

  test('a POST route under the prefix coexists; a GET one is a conflict', async () => {
    @Controller('/uploads')
    class Uploads {
      @Post('/*')
      upload() {
        return 'stored';
      }
    }
    @Module({ controllers: [Uploads] })
    class Root {}
    const app = await Bunavel.create(Root);
    app.useStaticAssets(pub, { prefix: '/uploads' });
    expect(await (await app.handle('/uploads/x', { method: 'POST' })).text()).toBe('stored');
    expect((await app.handle('/uploads/app.js')).status).toBe(200);
  });

  test('a prefix miss falls back to root-prefix files with or without middleware', async () => {
    mkdirSync(join(base, 'root', 'static'), { recursive: true });
    writeFileSync(join(base, 'root', 'static', 'fallback.txt'), 'fb');
    for (const withMiddleware of [false, true]) {
      const app = await Bunavel.create(AppModule);
      if (withMiddleware) app.use((_ctx: unknown, next: () => unknown) => next());
      app.useStaticAssets(pub, { prefix: '/static' });
      app.useStaticAssets(join(base, 'root'));
      const res = await app.handle('/static/fallback.txt');
      expect({ withMiddleware, status: res.status }).toEqual({ withMiddleware, status: 200 });
    }
  });

  test('middleware on a path served by a root-prefix directory does not warn', async () => {
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (m: string) => void warnings.push(m);
    try {
      @Module({})
      class Root {
        configure(c: MiddlewareConsumer) {
          c.apply((_ctx: unknown, next: () => unknown) => next()).forRoutes('/assets/*');
        }
      }
      const app = await Bunavel.create(Root);
      app.useStaticAssets(pub);
      await app.init();
    } finally {
      console.warn = original;
    }
    expect(warnings).toEqual([]);
  });

  test('root files cannot dodge path middleware with an unparseable Host', async () => {
    @Module({})
    class Root {
      configure(c: MiddlewareConsumer) {
        c.apply(() => new Response(null, { status: 401 })).forRoutes('/private/*');
      }
    }
    const app = await Bunavel.create(Root);
    app.useStaticAssets(pub);
    const server = await app.listen({ port: 0 });
    const send = (head: string) =>
      new Promise<number>((resolve) => {
        let buf = '';
        void Bun.connect({
          hostname: '127.0.0.1',
          port: server.port!,
          socket: {
            open: (s) => void s.write(head),
            data: (_s, d) => void (buf += d.toString()),
            close: () => resolve(Number(buf.split(' ')[1])),
          },
        });
      });
    try {
      expect(await send('GET /private/secret.txt HTTP/1.0\r\n\r\n')).toBe(401);
      for (const target of [
        '/x/../private/secret.txt',
        '/./private/secret.txt',
        '/private\\secret.txt',
        '/x/%2e%2e/private/secret.txt',
      ]) {
        for (const host of ['', 'Host: a b\r\n']) {
          const status = await send(`GET ${target} HTTP/1.0\r\n${host}\r\n`);
          expect({ target, host, status }).not.toEqual({ target, host, status: 200 });
        }
      }
    } finally {
      await app.close();
    }
  });

  test('a root static directory with a GET /* route fails at boot', async () => {
    @Controller('/')
    class Spa {
      @Get('/*')
      index() {
        return 'index';
      }
    }
    @Module({ controllers: [Spa] })
    class Root {}
    const app = await Bunavel.create(Root);
    app.useStaticAssets(pub);
    await expect(app.init()).rejects.toThrow(/would shadow every file/);
  });

  test('responses revalidate, and Content-Type follows the requested name', async () => {
    const app = await create();
    const res = await app.handle('/static/app.js');
    expect(res.headers.get('cache-control')).toBe('public, max-age=0');
    expect((await app.handle('/static/data.json')).headers.get('content-type')).toContain('json');
  });

  test('the bare-prefix redirect goes through middleware', async () => {
    const app = await Bunavel.create(AppModule);
    app.use(() => new Response(null, { status: 503 }));
    app.useStaticAssets(pub, { prefix: '/static' });
    expect((await app.handle('/static')).status).toBe(503);
  });

  test('a case variant cannot dodge case-sensitive middleware', async () => {
    @Module({})
    class Root {
      configure(c: MiddlewareConsumer) {
        c.apply(() => new Response(null, { status: 401 })).forRoutes('/static/private/*');
      }
    }
    const app = await Bunavel.create(Root);
    app.useStaticAssets(pub, { prefix: '/static' });
    expect((await app.handle('/static/private/secret.txt')).status).toBe(401);
    for (const p of [
      '/static/PRIVATE/secret.txt',
      '/static/Private/SECRET.txt',
      '/static/APP.js',
    ]) {
      expect({ p, status: (await app.handle(p)).status }).toEqual({ p, status: 404 });
    }
    expect((await app.handle('/static/data.json')).status).toBe(200); // in-directory symlink still fine
  });

  test("a named wildcard route ('/*path') also fails at boot with a root directory", async () => {
    @Controller('/')
    class Spa {
      @Get('/*path')
      index() {
        return 'index';
      }
    }
    @Module({ controllers: [Spa] })
    class Root {}
    const app = await Bunavel.create(Root);
    app.useStaticAssets(pub);
    await expect(app.init()).rejects.toThrow(/would shadow every file/);
  });

  test('a prefix under a broader GET wildcard fails at boot', async () => {
    @Controller('/api')
    class Api2 {
      @Get('/*')
      any() {
        return 'api';
      }
    }
    @Module({ controllers: [Api2] })
    class Root {}
    const app = await Bunavel.create(Root);
    app.useStaticAssets(pub, { prefix: '/api/files' });
    await expect(app.init()).rejects.toThrow(/sits under GET/);
  });

  test('a prefix works beside a GET /* route, and nested prefixes in either order', async () => {
    @Controller('/')
    class Spa {
      @Get('/*')
      index() {
        return 'spa';
      }
    }
    @Module({ controllers: [Spa] })
    class Root {}
    const app = await Bunavel.create(Root);
    app.useStaticAssets(pub, { prefix: '/assets' });
    app.useStaticAssets(join(pub, 'docs'), { prefix: '/assets/docs-root' });
    expect(await (await app.handle('/assets/app.js')).text()).toBe('console.log(1)');
    expect(await (await app.handle('/assets/docs-root/index.html')).text()).toBe('<h1>docs</h1>');
    expect(await (await app.handle('/elsewhere')).text()).toBe('spa');
  });

  test('a file written a moment after a listing is still served', async () => {
    const dir = join(base, 'fresh');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'a.txt'), 'a');
    @Module({})
    class Root {}
    const app = await Bunavel.create(Root);
    app.useStaticAssets(dir, { prefix: '/fresh' });
    expect((await app.handle('/fresh/a.txt')).status).toBe(200);
    writeFileSync(join(dir, 'new.txt'), 'new');
    expect(await (await app.handle('/fresh/new.txt')).text()).toBe('new');
  });

  test('several root directories are tried in order', async () => {
    const second = join(base, 'second');
    mkdirSync(second, { recursive: true });
    writeFileSync(join(second, 'only-here.txt'), 'second');
    @Module({})
    class Root {}
    const app = await Bunavel.create(Root);
    app.useStaticAssets(pub).useStaticAssets(second);
    expect(await (await app.handle('/app.js')).text()).toBe('console.log(1)');
    expect(await (await app.handle('/only-here.txt')).text()).toBe('second');
  });

  test('a directory redirect keeps the query string', async () => {
    const app = await create();
    expect((await app.handle('/static/docs?v=1')).headers.get('location')).toBe(
      '/static/docs/?v=1',
    );
  });

  test('middleware runs on static files', async () => {
    @Module({})
    class Root {
      configure(c: MiddlewareConsumer) {
        c.apply(async (_ctx: unknown, next: () => Response | Promise<Response>) => {
          const res = await next();
          res.headers.set('x-mw', '1');
          return res;
        }).forRoutes('/static/*');
      }
    }
    const app = await Bunavel.create(Root);
    app.useStaticAssets(pub, { prefix: '/static' });
    expect((await app.handle('/static/app.js')).headers.get('x-mw')).toBe('1');
  });

  test('a root prefix serves files without swallowing 404s, live', async () => {
    @Controller('/cats')
    class Cats {
      @Get('/')
      list() {
        return ['tom'];
      }
    }
    @Module({ controllers: [Cats] })
    class Root {
      configure(c: MiddlewareConsumer) {
        c.apply(
          () =>
            new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*' } }),
        ).forRoutes({ path: '*', method: 'OPTIONS' });
      }
    }
    const app = await Bunavel.create(Root);
    app.useStaticAssets(pub);
    const server = await app.listen({ port: 0 });
    try {
      const at = (p: string, init?: RequestInit) => fetch(new URL(p, server.url), init);
      expect(await (await at('/app.js')).text()).toBe('console.log(1)');
      expect(await (await at('/cats')).json()).toEqual(['tom']);
      const preflight = await at('/cats', { method: 'OPTIONS' });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
      const miss = await at('/nope', { method: 'POST' });
      expect(await miss.json()).toEqual({ statusCode: 404, message: 'Not Found' });
    } finally {
      await app.close();
    }
  });

  test('bad configuration fails fast', async () => {
    const app = await Bunavel.create(AppModule);
    expect(() => app.useStaticAssets(join(base, 'nope'))).toThrow(/not a directory/);
    expect(() => app.useStaticAssets(pub, { prefix: '/assets/*' })).toThrow(/plain path/);
    expect(() => app.useStaticAssets(pub, { prefix: '/my files' })).toThrow(/plain path/);
    expect(() => app.useStaticAssets(pub, { prefix: '/café' })).toThrow(/plain path/);
    app.useStaticAssets(pub, { prefix: '/assets' });
    expect(() => app.useStaticAssets(pub, { prefix: '/assets/' })).toThrow(/already served/);
    await app.init();
    expect(() => app.useStaticAssets(pub)).toThrow(/before listen/);
  });
});

describe('parseRange (used for files embedded in a compiled executable)', () => {
  test('single ranges, suffixes, open ends, clamping and unsatisfiable starts', () => {
    expect(parseRange(null, 10)).toBeUndefined();
    expect(parseRange('bytes=0-3', 10)).toEqual([0, 3]);
    expect(parseRange('bytes=4-', 10)).toEqual([4, 9]);
    expect(parseRange('bytes=-3', 10)).toEqual([7, 9]);
    expect(parseRange('bytes=-30', 10)).toEqual([0, 9]);
    expect(parseRange('bytes=5-99', 10)).toEqual([5, 9]);
    expect(parseRange('bytes=10-', 10)).toBe('unsatisfiable');
    expect(parseRange('bytes=10-12', 10)).toBe('unsatisfiable');
    expect(parseRange('bytes=-0', 10)).toBe('unsatisfiable');
    expect(parseRange('bytes=0-', 0)).toBe('unsatisfiable');
    expect(parseRange('bytes=-5', 0)).toBe('unsatisfiable');
  });

  test('malformed or multiple ranges are ignored (the whole file is served)', () => {
    for (const header of ['bytes=5-2', 'bytes=-', 'bytes=0-1,3-4', 'items=0-1', 'bytes=a-b', ''])
      expect(parseRange(header, 10)).toBeUndefined();
  });
});
