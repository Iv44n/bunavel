import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  Post,
  type Application,
  type Ctx,
  type HtmlOptions,
  type MiddlewareConsumer,
  type Next,
  type Context,
} from 'bunavel';
import { WebSocketGateway } from 'bunavel/ws';
import dashboard from './fixtures/fullstack/dashboard.html';
import index from './fixtures/fullstack/index.html';
import { listenLocal } from './fixtures/listen';

const fixture = join(import.meta.dir, 'fixtures', 'fullstack');
const tmp = mkdtempSync(join(tmpdir(), 'bunavel-html-'));

writeFileSync(join(tmp, 'logo.txt'), 'logo');
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

@Controller('/api/hello')
class HelloController {
  @Get('/')
  hello() {
    return { hello: 'world' };
  }
}

@Controller('cats')
class CatsController {
  @Get('/:id')
  one(ctx: Ctx<'/:id'>) {
    return { cat: ctx.params.id };
  }
}

@Module({ controllers: [HelloController, CatsController] })
class ApiModule {}

async function serve(setup: (app: Application) => void, development?: boolean) {
  const app = await Bunavel.create(ApiModule);

  setup(app);
  const server = await listenLocal(app, { development });
  const at = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);

  return { app, server, at, [Symbol.asyncDispose]: () => app.close() };
}

/** The asset URLs (scripts and stylesheets) a bundled page references. */
function assets(html: string): string[] {
  return [...html.matchAll(/<(?:script|link)\b[^>]*?(?:src|href)="([^"]+)"/g)].map((m) => m[1]!);
}

async function bundledAssets(at: (p: string) => Promise<Response>, html: string) {
  const out = { js: '', css: '' };

  for (const url of assets(html)) {
    const res = await at(url);

    expect(res.status).toBe(200);
    const type = res.headers.get('content-type') ?? '';

    if (type.includes('css')) out.css += await res.text();
    else if (type.includes('javascript')) out.js += await res.text();
  }

  return out;
}

describe('useHtml: pages', () => {
  test('serves a page and its bundled TSX and CSS (development)', async () => {
    await using s = await serve((app) => app.useHtml('/', index));
    expect(s.server.development).toBe(true);
    const res = await s.at('/');

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();

    expect(html).toContain('<title>fullstack fixture</title>');
    expect(html).not.toContain('main.tsx'); // replaced by the bundle
    const { js, css } = await bundledAssets(s.at, html);

    expect(js).toContain('fullstack-fixture-entry');
    expect(js).not.toContain('interface Greeting'); // TypeScript stripped
    expect(css).toContain('#root');
    // Not a wildcard: other paths keep the JSON 404.
    const miss = await s.at('/elsewhere');

    expect(miss.status).toBe(404);
    expect(await miss.json()).toEqual({ statusCode: 404, message: 'Not Found' });
  });

  test('development: false bundles once, minified; a map registers several pages', async () => {
    await using s = await serve(
      (app) => app.useHtml({ '/': index, '/dashboard': dashboard }),
      false,
    );
    expect(s.server.development).toBe(false);
    const home = await (await s.at('/')).text();
    const { js, css } = await bundledAssets(s.at, home);

    expect(js).toContain('fullstack-fixture-entry');
    expect(css).toContain('#639'); // minified rebeccapurple
    const dash = await s.at('/dashboard');

    expect(dash.status).toBe(200);
    const dashHtml = await dash.text();

    expect(dashHtml).toContain('<title>dashboard fixture</title>');
    expect((await bundledAssets(s.at, dashHtml)).js).toContain('dashboard-fixture-entry');
  });

  test('only GET and HEAD get the page; other methods get a JSON 405', async () => {
    await using s = await serve((app) => app.useHtml('/', index));
    const head = await s.at('/', { method: 'HEAD' });

    expect(head.status).toBe(200);
    expect(head.headers.get('content-type')).toContain('text/html');

    for (const method of ['POST', 'PUT', 'DELETE']) {
      const res = await s.at('/', { method });

      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('GET, HEAD, OPTIONS');
      expect(await res.json()).toEqual({ statusCode: 405, message: 'Method Not Allowed' });
    }
  });

  test("a page shares its path with the route's other methods", async () => {
    @Controller('/')
    class Form {
      @Post('/')
      submit() {
        return { posted: true };
      }
    }
    @Module({ controllers: [Form] })
    class FormModule {}
    const app = await Bunavel.create(FormModule);

    app.useHtml('/', index);
    const server = await listenLocal(app);

    try {
      expect(await (await fetch(server.url)).text()).toContain('fullstack fixture');
      const post = await fetch(server.url, { method: 'POST' });

      expect(await post.json()).toEqual({ posted: true });
      expect(await (await app.handle('/', { method: 'POST' })).json()).toEqual({ posted: true });
      expect((await app.handle('/')).status).toBe(501);
    } finally {
      await app.close();
    }
  });

  test('listed in routeList(); not in routes() (Bun serves the bundle itself)', async () => {
    const app = await Bunavel.create(ApiModule);

    app.useHtml('/*', index);
    const list = app.routeList();

    expect(list).toContainEqual({
      method: 'GET',
      path: '/*',
      controller: 'html',
      handler: index.index,
    });

    // Reserved for the JSON 404: the default exclude and the controller prefixes.
    for (const path of ['/api', '/api/*', '/cats', '/cats/*']) {
      expect(list).toContainEqual({ method: 'GET', path, controller: 'html', handler: 'notFound' });
    }

    expect(app.routes()['/*']).toBeUndefined();
  });
});

describe('useHtml: single-page app fallback', () => {
  const spa = (app: Application, options?: HtmlOptions) => {
    app.useStaticAssets(tmp, { prefix: '/assets' });
    app.mount('/hooks', () => new Response('mounted'));
    app.useHtml('/*', index, options);
  };

  test('client-side routes get the page; API routes, mounts and static files win', async () => {
    await using s = await serve((app) => spa(app));

    for (const path of ['/', '/deep/client/route', '/settings?tab=1', '/apiary']) {
      const res = await s.at(path);

      expect(res.status).toBe(200);
      expect(await res.text()).toContain('fullstack fixture');
    }

    expect(await (await s.at('/api/hello')).json()).toEqual({ hello: 'world' });
    expect(await (await s.at('/cats/7')).json()).toEqual({ cat: '7' });
    expect(await (await s.at('/hooks/x')).text()).toBe('mounted');
    expect(await (await s.at('/assets/logo.txt')).text()).toBe('logo');
  });

  test('keeps the JSON 404 under /api, controller prefixes and static prefixes; 405 for non-GET', async () => {
    await using s = await serve((app) => spa(app));
    const misses: Array<[string, string]> = [
      ['GET', '/api'],
      ['GET', '/api/nope'],
      ['GET', '/api/hello/extra'],
      ['GET', '/cats'],
      ['GET', '/cats/7/edit'],
      ['GET', '/assets/missing.txt'],
      // Reserved for the 404: the page's GET doesn't make it a 405.
      ['POST', '/api/nope'],
      ['DELETE', '/cats/7/edit'],
    ];

    for (const [method, path] of misses) {
      const res = await s.at(path, { method });

      expect(`${method} ${path} ${res.status}`).toBe(`${method} ${path} 404`);
      expect(await res.json()).toEqual({ statusCode: 404, message: 'Not Found' });
    }

    // Pages answer GET and HEAD only.
    for (const [method, path] of [
      ['POST', '/deep/client/route'],
      ['DELETE', '/'],
    ]) {
      const res = await s.at(path!, { method });

      expect(`${method} ${path} ${res.status}`).toBe(`${method} ${path} 405`);
      expect(res.headers.get('allow')).toBe('GET, HEAD, OPTIONS');
    }

    const head = await s.at('/api/nope', { method: 'HEAD' });

    expect(head.status).toBe(404);
    const headPage = await s.at('/deep', { method: 'HEAD' });

    expect(headPage.status).toBe(200);
  });

  test("the page's own assets and Bun's dev client aren't shadowed", async () => {
    await using s = await serve((app) => spa(app));
    const html = await (await s.at('/a/b/c')).text();

    expect(assets(html).length).toBeGreaterThan(0);
    const { js } = await bundledAssets(s.at, html);

    expect(js).toContain('fullstack-fixture-entry');

    for (const url of assets(html)) expect(url.startsWith('/')).toBe(true); // deep links work
  });

  test('exclude replaces the default /api', async () => {
    await using s = await serve((app) => app.useHtml('/*', index, { exclude: ['/rpc'] }));
    expect((await s.at('/rpc/x')).status).toBe(404);
    expect((await s.at('/api/nope')).status).toBe(200); // no longer excluded
    expect((await s.at('/cats/1/x')).status).toBe(404); // controller prefixes always are
  });

  test("a page under a prefix also answers the bare prefix; '/app/*' leaves the rest alone", async () => {
    await using s = await serve((app) => app.useHtml({ '/app/*': index, '/dashboard': dashboard }));

    for (const path of ['/app', '/app/', '/app/users/1']) {
      expect(await (await s.at(path)).text()).toContain('fullstack fixture');
    }

    expect(await (await s.at('/dashboard')).text()).toContain('dashboard fixture');
    expect((await s.at('/other')).status).toBe(404);
  });

  test("bunavel middleware doesn't run on pages, but does on API routes and reserved 404s", async () => {
    await using s = await serve((app) => {
      app.use(async (_ctx, next) => {
        const res = await next();

        res.headers.set('x-mw', '1');

        return res;
      });
      app.useHtml('/*', index);
    });
    expect((await s.at('/client')).headers.get('x-mw')).toBeNull();
    expect((await s.at('/api/hello')).headers.get('x-mw')).toBe('1');
    expect((await s.at('/api/nope')).headers.get('x-mw')).toBe('1');
  });
});

describe('useHtml: reserved prefixes and :param routes', () => {
  @Controller('/')
  class Repos {
    @Get('/:username')
    user(ctx: Ctx<'/:username'>) {
      return { user: ctx.params.username };
    }
    @Get('/:org/:repo')
    repo(ctx: Ctx<'/:org/:repo'>) {
      return { org: ctx.params.org, repo: ctx.params.repo };
    }
  }
  @Controller('settings')
  class Settings {
    @Get('/profile')
    profile() {
      return { profile: true };
    }
  }
  @Module({ controllers: [Repos, Settings] })
  class ReposModule {
    configure(consumer: MiddlewareConsumer) {
      // Path-targeted: the param route checks req.params against the request per request.
      consumer
        .apply(async (_ctx: Context, next: Next) => {
          const res = await next();

          res.headers.set('x-repo-mw', '1');

          return res;
        })
        .forRoutes('/:org/:repo');
    }
  }

  test("a reserved prefix still reaches the ':param' routes that matched it", async () => {
    const app = await Bunavel.create(ReposModule);

    app.useHtml('/*', index);
    const server = await listenLocal(app);

    try {
      const cases: Array<[string, string, number, unknown]> = [
        ['GET', '/settings', 200, { user: 'settings' }],
        ['GET', '/settings/foo', 200, { org: 'settings', repo: 'foo' }],
        ['GET', '/settings/profile', 200, { profile: true }],
        ['GET', '/api', 200, { user: 'api' }],
        ['GET', '/api/x', 200, { org: 'api', repo: 'x' }],
        ['GET', '/api/caf%C3%A9', 200, { org: 'api', repo: 'café' }],
        ['GET', '/settings/a/b', 404, { statusCode: 404, message: 'Not Found' }],
        ['GET', '/api/a/b', 404, { statusCode: 404, message: 'Not Found' }],
      ];

      for (const [method, path, status, body] of cases) {
        for (const res of [
          await fetch(new URL(path, server.url), { method }),
          await app.handle(path, { method }),
        ]) {
          expect(`${path} ${res.status}`).toBe(`${path} ${status}`);
          expect(await res.json()).toEqual(body);
        }
      }

      const live = await fetch(new URL('/api/x', server.url));

      expect(live.headers.get('x-repo-mw')).toBe('1');
      expect((await app.handle('/api/x')).headers.get('x-repo-mw')).toBe('1');
      const head = await fetch(new URL('/settings/foo', server.url), { method: 'HEAD' });

      expect(head.status).toBe(200);
      expect(head.headers.get('content-type')).toContain('application/json');
      expect((await fetch(new URL('/a/b/c', server.url))).headers.get('content-type')).toContain(
        'text/html',
      );
    } finally {
      await app.close();
    }
  });
});

describe('useHtml: app.handle()', () => {
  test('answers 501 for a page (Bun bundles only inside Bun.serve); routing is the same', async () => {
    const app = await Bunavel.create(ApiModule);

    app.useHtml('/*', index);
    const page = await app.handle('/deep/client/route');

    expect(page.status).toBe(501);
    expect(page.headers.get('x-bunavel-html')).toBe('/*');
    expect(await page.text()).toContain('Bun bundles HTML imports only inside Bun.serve');
    expect((await app.handle('/deep', { method: 'HEAD' })).status).toBe(501);
    expect(await (await app.handle('/api/hello')).json()).toEqual({ hello: 'world' });
    expect((await app.handle('/api/nope')).status).toBe(404);
    expect((await app.handle('/cats/1/edit')).status).toBe(404);
    expect((await app.handle('/deep', { method: 'POST' })).status).toBe(405);
  });
});

describe('useHtml: boot-time errors', () => {
  async function boot(
    setup: (app: Application) => void,
    root: Parameters<typeof Bunavel.create>[0] = ApiModule,
  ) {
    const app = await Bunavel.create(root);

    setup(app);

    return app.init();
  }

  test('a page on a path a GET route, mount, static prefix or gateway serves', async () => {
    await expect(boot((app) => app.useHtml('/api/hello', index))).rejects.toThrow(
      "useHtml('/api/hello'): GET '/api/hello' is already served by HelloController.hello",
    );
    await expect(
      boot((app) => app.mount('/', () => new Response('x')).useHtml('/*', index)),
    ).rejects.toThrow("GET '/*' is already served by mount.fetch");
    await expect(
      boot((app) => app.useStaticAssets(tmp, { prefix: '/assets' }).useHtml('/assets/*', index)),
    ).rejects.toThrow(`GET '/assets/*' is already served by useStaticAssets('${tmp}')`);

    @WebSocketGateway('/ws')
    class Gateway {}
    @Module({ providers: [Gateway] })
    class WsModule {}
    await expect(boot((app) => app.useHtml('/ws', index), WsModule)).rejects.toThrow(
      "GET '/ws' is already served by Gateway.websocket",
    );
  });

  test("a root static directory with a '/*' page, or holding a wildcard page's base", async () => {
    await expect(boot((app) => app.useStaticAssets(tmp).useHtml('/*', index))).rejects.toThrow(
      "useHtml('/*') would shadow every file of useStaticAssets",
    );
    const pub = join(tmp, 'rootpub');

    mkdirSync(join(pub, 'app'), { recursive: true });
    writeFileSync(join(pub, 'app', 'logo.txt'), 'logo');
    await expect(boot((app) => app.useStaticAssets(pub).useHtml('/app/*', index))).rejects.toThrow(
      `useHtml('/app/*') would shadow the files under '/app/' of useStaticAssets('${pub}')`,
    );
    // No 'app' directory there: nothing to hide, and an exact page never shadows files.
    await expect(
      boot((app) => app.useStaticAssets(pub).useHtml({ '/web/*': index, '/': dashboard })),
    ).resolves.toBe(undefined);
  });

  test('a wildcard page inside an excluded prefix or on a controller prefix', async () => {
    const app = await Bunavel.create(ApiModule);

    expect(() => app.useHtml('/api/docs/*', index)).toThrow(
      "useHtml('/api/docs/*') lies inside the excluded prefix '/api'",
    );
    await expect(boot((a) => a.useHtml('/cats/*', index))).rejects.toThrow(
      "useHtml('/cats/*'): '/cats' is a controller prefix",
    );
    // Another page's reservation covers this wildcard page.
    await expect(
      boot((a) => a.useHtml('/*', index, { exclude: ['/rpc'] }).useHtml('/rpc/*', dashboard)),
    ).rejects.toThrow("useHtml('/rpc/*') lies inside '/rpc', which useHtml('/*') keeps");
    // An exact page inside an excluded prefix is fine: it's more specific.
    await expect(boot((a) => a.useHtml({ '/*': index, '/api/docs': dashboard }))).resolves.toBe(
      undefined,
    );
  });

  test('invalid paths, values and options are rejected when registered', async () => {
    const app = await Bunavel.create(ApiModule);
    const bad = [
      'nope',
      '/a/:id',
      '/a*',
      '/a/*/b',
      '/a//b',
      '/a/../b',
      '/a/',
      '/ä',
      '//*',
      '/a//*',
    ];

    for (const path of bad) {
      expect(() => app.useHtml(path, index)).toThrow(`useHtml('${path}'): use a literal path`);
    }

    const notABundle: unknown = '<html></html>';

    expect(() => app.useHtml('/', notABundle as typeof index)).toThrow('expected an HTML import');
    expect(() => app.useHtml('/', index, { exclude: ['/api'] })).toThrow(
      "'exclude' only applies to a wildcard page",
    );
    expect(() => app.useHtml({ '/': index, '/x': dashboard }, { exclude: ['/api'] })).toThrow(
      "useHtml({ '/', '/x' }): 'exclude' only applies to a wildcard page",
    );
    expect(() => app.useHtml('/*', index, { exclude: ['api'] })).toThrow(
      "exclude 'api' must be a plain path prefix",
    );
    app.useHtml('/', index);
    expect(() => app.useHtml('/', dashboard)).toThrow("'/' already serves an HTML page");
    await app.init();
    expect(() => app.useHtml('/x', index)).toThrow('must be called before listen()');
  });
});

describe('useHtml: production build (bun build --target=bun --production)', () => {
  test('the built server serves the page, its assets and the API; handle() reads the manifest', async () => {
    const out = join(tmp, 'dist');
    const build = Bun.spawnSync(
      [
        process.execPath,
        'build',
        '--target=bun',
        '--production',
        '--public-path=/',
        `--outdir=${out}`,
        join(fixture, 'server.ts'),
      ],
      // bun test sets NODE_ENV=test, which the build would inline over --production's.
      { stderr: 'pipe', stdout: 'pipe', env: { ...process.env, NODE_ENV: 'production' } },
    );

    expect(build.stderr.toString()).toBe('');
    expect(build.exitCode).toBe(0);
    // Bun resolves the manifest's files against the working directory: run from the output dir.
    const proc = Bun.spawn([process.execPath, 'server.js'], {
      cwd: out,
      stdout: 'pipe',
      stderr: 'inherit',
      env: { ...process.env, NODE_ENV: 'production' },
    });

    try {
      const reader = proc.stdout.getReader();
      let line = '';

      while (!line.includes('\n')) {
        const { value, done } = await reader.read();

        if (done) break;

        line += new TextDecoder().decode(value);
      }

      const info = JSON.parse(line) as {
        url: string;
        development: boolean;
        handle: { status: number; type: string; body: string };
      };

      expect(info.development).toBe(false);
      // In-process: the built HTML entry, read from disk.
      expect(info.handle.status).toBe(200);
      expect(info.handle.type).toContain('text/html');
      expect(info.handle.body).toContain('fullstack fixture');

      const at = (path: string) => fetch(new URL(path, info.url));
      const html = await (await at('/some/deep/route')).text();

      expect(html).toBe(info.handle.body);
      const { js, css } = await bundledAssets(at, html);

      expect(js).toContain('fullstack-fixture-entry');
      expect(css).toContain('#639');
      expect(await (await at('/api/hello')).json()).toEqual({ hello: 'world' });
      expect((await at('/api/nope')).status).toBe(404);
    } finally {
      proc.kill();
      await proc.exited;
    }
  }, 30_000);
});
