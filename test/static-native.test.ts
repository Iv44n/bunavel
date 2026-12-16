import { describe, expect, test } from 'bun:test';
import { unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Bunavel, Controller, Get, Module, type MiddlewareConsumer } from 'bunavel';
import {
  dirDrifted,
  scanNativeFiles,
  urlSegment,
} from '../packages/http/src/http/static/native-files';
import { staticDef } from '../packages/http/src/http/static/static-def';
import { Empty, fixture, jsCalls, live, raw } from './fixtures/static-files';
import { listenLocal } from './fixtures/listen';

describe('native static files (the fast path)', () => {
  test('files present at boot are served by Bun, with ETag, Last-Modified, 304s, HEAD and Range', async () => {
    const { app, at } = await live(fixture());

    try {
      let res: Response | undefined;

      expect(await jsCalls(async () => void (res = await at('/static/app.js')))).toBe(0);
      expect(res!.status).toBe(200);
      expect(await res!.text()).toBe('console.log(1)');
      expect(res!.headers.get('content-type')).toContain('javascript');
      expect(res!.headers.get('cache-control')).toBe('public, max-age=0');
      const etag = res!.headers.get('etag')!;

      expect(etag).toMatch(/^W\/"e-[0-9a-f]+"$/);
      const modified = res!.headers.get('last-modified')!;

      expect(Date.parse(modified)).toBeGreaterThan(0);
      const calls = await jsCalls(async () => {
        const fresh = await at('/static/app.js', { headers: { 'if-modified-since': modified } });

        expect((await at('/static/app.js', { headers: { 'if-none-match': etag } })).status).toBe(
          304,
        );
        expect(fresh.status).toBe(304);
        const head = await at('/static/app.js', { method: 'HEAD' });

        expect(head.status).toBe(200);
        expect(head.headers.get('content-length')).toBe('14');
        expect(await head.text()).toBe('');
        const part = await at('/static/app.js', { headers: { range: 'bytes=0-6' } });

        expect(part.status).toBe(206);
        expect(part.headers.get('content-range')).toBe('bytes 0-6/14');
        expect(await part.text()).toBe('console');
        const beyond = await at('/static/app.js', { headers: { range: 'bytes=99-' } });

        expect(beyond.status).toBe(416);
        expect(await (await at('/static/a%20b.txt')).text()).toBe('spaced');
        expect(await (await at('/static/logo@2x.png')).text()).toBe('png');
        const index = await at('/static/docs/');

        expect(await index.text()).toBe('<h1>docs</h1>');
        expect(index.headers.get('content-type')).toContain('html');
      });

      expect(calls).toBe(0);
    } finally {
      await app.close();
    }
  });

  test('other spellings, directories and methods still reach the JavaScript handler', async () => {
    const { app, at, server } = await live(fixture());

    try {
      // '%40' for '@' misses the native route ('logo@2x.png'), and is served all the same.
      expect(
        await jsCalls(async () => void (await at('/static/logo%402x.png')).text()),
      ).toBeGreaterThan(0);
      const redirect = await at('/static/docs?v=1', { redirect: 'manual' });

      expect(redirect.status).toBe(301);
      expect(redirect.headers.get('location')).toBe('/static/docs/?v=1');
      const post = await at('/static/app.js', { method: 'POST' });

      expect(post.status).toBe(405);
      expect(await post.json()).toEqual({ statusCode: 405, message: 'Method Not Allowed' });
      // In-directory symlinks are served from JavaScript, with the requested name's type.
      const linked = await at('/static/data.json');

      expect(linked.status).toBe(200);
      expect(linked.headers.get('content-type')).toContain('json');
      expect((await raw(server, '/static/APP.js')).status).toBe(404);
    } finally {
      await app.close();
    }
  });

  test('a file changed, deleted or added after boot is served as it is now', async () => {
    const pub = fixture();
    const { app, at } = await live(pub);

    try {
      writeFileSync(join(pub, 'app.js'), 'console.log(2) // longer');
      utimesSync(join(pub, 'app.js'), new Date(), new Date(Date.now() + 5000));
      const changed = await at('/static/app.js');

      expect(await changed.text()).toBe('console.log(2) // longer');
      unlinkSync(join(pub, 'app.js'));
      const gone = await at('/static/app.js');

      expect(gone.status).toBe(404);
      expect(await gone.json()).toEqual({ statusCode: 404, message: 'Not Found' });
      writeFileSync(join(pub, 'app.js'), 'back');
      expect(await (await at('/static/app.js')).text()).toBe('back');
      writeFileSync(join(pub, 'late.txt'), 'late');
      expect(await (await at('/static/late.txt')).text()).toBe('late');
    } finally {
      await app.close();
    }
  });

  test('routes keep precedence over files: exact, param, and root files under any route', async () => {
    const pub = fixture();

    writeFileSync(join(pub, 'api'), 'file');
    @Controller('/static')
    class Api {
      @Get('/api')
      api() {
        return 'controller';
      }
    }
    @Controller('/s2')
    class ByName {
      @Get('/:name')
      byName() {
        return 'param';
      }
    }
    @Controller()
    class Slug {
      @Get('/:slug')
      slug() {
        return 'slug';
      }
    }
    @Module({ controllers: [Api, ByName, Slug] })
    class Root {}
    const app = await Bunavel.create(Root);

    app.useStaticAssets(pub, { prefix: '/static' });
    app.useStaticAssets(pub, { prefix: '/s2' });
    app.useStaticAssets(pub);
    const server = await listenLocal(app);

    try {
      const text = async (p: string) => (await fetch(new URL(p, server.url))).text();

      expect(await text('/static/api')).toBe('controller');
      expect(await text('/s2/app.js')).toBe('param');
      expect(await text('/app.js')).toBe('slug');
      expect(await text('/docs/')).toBe('<h1>docs</h1>'); // no route matches it
      expect(await text('/static/app.js')).toBe('console.log(1)');
    } finally {
      await app.close();
    }
  });

  test('where middleware applies, every file goes through it as before', async () => {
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
    const { app, at } = await live(fixture(), undefined, Root);

    try {
      let res: Response | undefined;

      expect(await jsCalls(async () => void (res = await at('/static/app.js')))).toBeGreaterThan(0);
      expect(res!.headers.get('x-mw')).toBe('1');
    } finally {
      await app.close();
    }
  });

  test('a root directory is served natively when no route or middleware claims the path', async () => {
    const pub = fixture();
    const app = await Bunavel.create(Empty);

    app.useStaticAssets(pub);
    const server = await listenLocal(app);

    try {
      let res: Response | undefined;
      const calls = await jsCalls(
        async () => void (res = await fetch(new URL('/app.js', server.url))),
      );

      expect(calls).toBe(0);
      expect(await res!.text()).toBe('console.log(1)');
    } finally {
      await app.close();
    }
  });

  test('dirDrifted: an added entry drifts; a recent mtime counts once; a future one never', () => {
    const pub = fixture();
    const def = staticDef(pub);

    const age = (s: number) => {
      for (const d of scanNativeFiles(def).dirs) utimesSync(d.path, s, s);
    };

    const now = Date.now() / 1000;

    // Just made: the mtime is too recent to trust on a coarse clock.
    expect(scanNativeFiles(def).dirs.every((d) => dirDrifted(d))).toBe(true);

    age(now - 60);
    const aged = scanNativeFiles(def).dirs;

    expect(aged.some((d) => dirDrifted(d))).toBe(false);
    writeFileSync(join(pub, 'docs', 'new.txt'), 'new');
    expect(aged.filter((d) => dirDrifted(d)).map((d) => d.path)).toEqual([join(pub, 'docs')]);

    // Clock skew: an mtime ahead of the scan isn't "recent", so it doesn't drift forever.
    age(now + 3600);
    expect(scanNativeFiles(def).dirs.some((d) => dirDrifted(d))).toBe(false);
  });

  test('scanNativeFiles: breadth first, bounded, no dotfiles, symlinks, wildcards or backslashes', () => {
    const pub = fixture();

    writeFileSync(join(pub, 'star*.txt'), 'x');
    writeFileSync(join(pub, 'back\\slash.txt'), 'x');
    writeFileSync(join(pub, 'café.txt'), 'x');
    writeFileSync(join(pub, 'café.bin'), 'x'); // octet-stream, non-ASCII: stays in JavaScript
    writeFileSync(join(pub, 'q"x.bin'), 'x');
    const all = scanNativeFiles(staticDef(pub, { prefix: '/static' }));

    expect(all.truncated).toBe(false);
    expect(all.files.map((f) => f.url)).toEqual([
      '/static/a%20b.txt',
      '/static/app.js',
      '/static/caf%C3%A9.txt',
      '/static/data.abc',
      '/static/logo@2x.png',
      '/static/q%22x.bin',
      '/static/docs/index.html',
      '/static/docs/',
    ]);
    const headers = (url: string) => all.files.find((f) => f.url === url)!.headers;

    // As Bun's JavaScript path sends them: octet-stream gets a filename, unless it holds '"'.
    expect(headers('/static/data.abc')['content-disposition']).toBe('filename="data.abc"');
    expect(headers('/static/q%22x.bin')['content-disposition']).toBeUndefined();
    expect(headers('/static/app.js')['content-disposition']).toBeUndefined();
    expect(headers('/static/app.js').etag).toMatch(/^W\/"e-[0-9a-f]+"$/);
    const two = scanNativeFiles(staticDef(pub), { maxFiles: 2, maxDirs: 10 });

    expect(two).toMatchObject({ truncated: true });
    expect(two.files.map((f) => f.url)).toEqual(['/a%20b.txt', '/app.js']);
    const shallow = scanNativeFiles(staticDef(pub), { maxFiles: 100, maxDirs: 1 });

    expect(shallow.truncated).toBe(true);
    expect(shallow.files.some((f) => f.url.startsWith('/docs/'))).toBe(false);
    expect(urlSegment("report (1)!$&'+,;=@~.txt")).toBe("report%20(1)!$&'+,;=@~.txt");
    expect(urlSegment('a:b#c?d%e')).toBe('a%3Ab%23c%3Fd%25e');
  });
});
