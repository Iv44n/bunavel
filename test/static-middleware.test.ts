import { describe, expect, test } from 'bun:test';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  requestId,
  type ConfiguresMiddleware,
  type MiddlewareConsumer,
  type MiddlewareFunction,
} from 'bunavel';
import { eventually, fixture, jsCalls, watching } from './fixtures/static-files';
import { listenLocal } from './fixtures/listen';

/** Middleware that refuses the request, so a test sees whether it ran. */
const deny: MiddlewareFunction = () => new Response('denied', { status: 401 });

@Controller('/api')
class Api {
  @Get('/me')
  me() {
    return 'me';
  }
}

/** A public directory with a private/ folder, served under `prefix` with `configure`'s middleware. */
async function serve(
  configure: (c: MiddlewareConsumer) => void,
  options: { prefix?: string; middleware?: boolean; global?: boolean } = {},
) {
  @Module({ controllers: [Api] })
  class AppModule implements ConfiguresMiddleware {
    configure(consumer: MiddlewareConsumer) {
      configure(consumer);
    }
  }
  const pub = fixture();

  mkdirSync(join(pub, 'private'));
  writeFileSync(join(pub, 'private', 'x.txt'), 'private');
  const app = await Bunavel.create(AppModule);

  if (options.global) app.use(requestId());

  app.useStaticAssets(pub, { prefix: options.prefix ?? '/static', middleware: options.middleware });
  const server = await listenLocal(app);
  const at = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);

  /** Status, and whether JavaScript served it (natively served files never call Bun.file()). */
  const probe = async (path: string, method = 'GET') => {
    let status = 0;
    const calls = await jsCalls(async () => {
      status = (await at(path, { method })).status;
    });

    return { status, native: calls === 0 };
  };

  return { app, pub, at, probe };
}

describe('middleware is decided per file', () => {
  test('a guarded folder gets its middleware; its siblings stay native, with or without the option', async () => {
    const cases: Array<[string | { path: string; method: never }, string, string]> = [
      ['/static/private/*', '/static/private/x.txt', '/static/app.js'],
      ['/static/private/x.txt', '/static/private/x.txt', '/static/app.js'],
      ['/:section/private/*', '/static/private/x.txt', '/static/app.js'],
      ['/static/:dir/x.txt', '/static/private/x.txt', '/static/app.js'],
      [
        { path: '/static/private/*', method: 'GET' as never },
        '/static/private/x.txt',
        '/static/app.js',
      ],
      ['/static/priv%61te/*', '/static/private/x.txt', '/static/app.js'],
    ];

    for (const middleware of [false, undefined]) {
      for (const [target, guarded, sibling] of cases) {
        const { app, probe } = await serve((c) => c.apply(deny).forRoutes(target), { middleware });

        try {
          const label = { target, middleware };

          expect({ ...label, status: (await probe(guarded)).status }).toEqual({
            ...label,
            status: 401,
          });
          expect({ ...label, ...(await probe(sibling)) }).toEqual({
            ...label,
            status: 200,
            native: true,
          });
        } finally {
          await app.close();
        }
      }
    }
  });

  test('middleware on HEAD only guards HEAD', async () => {
    const { app, probe } = await serve(
      (c) => c.apply(deny).forRoutes({ path: '/static/private/*', method: 'HEAD' as never }),
      { middleware: false },
    );

    try {
      expect((await probe('/static/private/x.txt', 'HEAD')).status).toBe(401);
      expect(await probe('/static/private/x.txt')).toEqual({ status: 200, native: true });
    } finally {
      await app.close();
    }
  });

  test('allowed layouts serve natively', async () => {
    // [middleware, prefix, option, whether it guards /api/me]
    const layouts: Array<[(c: MiddlewareConsumer) => void, string, boolean | undefined, boolean]> =
      [
        [(c) => c.apply(deny).forRoutes('/api/*'), '/static', false, true],
        [(c) => c.apply(deny).forRoutes(Api), '/static', false, true],
        [
          (c) => c.apply(deny).forRoutes({ path: '/static/private/*', method: 'POST' as never }),
          '/static',
          false,
          false,
        ],
        [(c) => c.apply(deny).forRoutes('/STATIC/private/*'), '/static', false, false],
        [(c) => c.apply(deny).exclude('/static/private/*').forRoutes('*'), '/static', false, true],
        [
          (c) => c.apply(deny).exclude('/static/*').forRoutes('/static/*'),
          '/static',
          undefined,
          false,
        ],
        [(c) => c.apply(deny).forRoutes('*'), '/', false, true],
        // The common layout: a single-page app at the root, auth on the API. No option needed.
        [(c) => c.apply(deny).forRoutes('/api/*'), '/', undefined, true],
        [(c) => c.apply(deny).forRoutes(Api), '/', undefined, true],
      ];

    for (const [n, [configure, prefix, middleware, guardsApi]] of layouts.entries()) {
      const { app, probe, at } = await serve(configure, { prefix, middleware });
      const base = prefix === '/' ? '' : prefix;

      try {
        for (const path of [`${base}/private/x.txt`, `${base}/app.js`]) {
          expect({ n, path, ...(await probe(path)) }).toEqual({
            n,
            path,
            status: 200,
            native: true,
          });
        }

        expect({ n, api: (await at('/api/me')).status }).toEqual({ n, api: guardsApi ? 401 : 200 });
      } finally {
        await app.close();
      }
    }
  });

  test('a root directory with the option still runs path-targeted middleware on covered files', async () => {
    const { app, probe } = await serve((c) => c.apply(deny).forRoutes('/private/*'), {
      prefix: '/',
      middleware: false,
      global: true,
    });

    try {
      expect((await probe('/private/x.txt')).status).toBe(401);
      expect(await probe('/app.js')).toEqual({ status: 200, native: true });
    } finally {
      await app.close();
    }
  });

  test('without the option, app.use() middleware keeps every file in JavaScript', async () => {
    const { app, probe, at } = await serve(() => {}, { global: true });

    try {
      expect(await probe('/static/app.js')).toEqual({ status: 200, native: false });
      expect((await at('/static/app.js')).headers.get('x-request-id')).not.toBeNull();
    } finally {
      await app.close();
    }
  });

  test('a file added after boot under a guarded path gets the middleware too', async () => {
    const { app, pub, at, probe } = await serve(
      (c) => c.apply(deny).forRoutes('/static/private/*'),
      {
        middleware: false,
      },
    );

    try {
      await watching(pub, at);
      writeFileSync(join(pub, 'private', 'later.txt'), 'later');
      writeFileSync(join(pub, 'later.txt'), 'later');
      await eventually(async () =>
        expect(await probe('/static/later.txt')).toEqual({ status: 200, native: true }),
      );
      // Before and after the rebuild alike.
      expect((await at('/static/private/later.txt')).status).toBe(401);
    } finally {
      await app.close();
    }
  });
});

describe('root directories are tried in order', () => {
  test('the first directory wins on every path, and its middleware applies', async () => {
    const orders: Array<[boolean, boolean]> = [
      [true, false],
      [false, true],
      [false, false],
      [true, true],
    ];

    for (const native of [true, false]) {
      for (const [a, b] of orders) {
        for (const auth of [false, true]) {
          const [dirA, dirB] = [fixture(), fixture()];

          writeFileSync(join(dirA, 'same.txt'), 'A');
          writeFileSync(join(dirB, 'same.txt'), 'B');
          @Module({})
          class AppModule {}
          const app = await Bunavel.create(AppModule);

          if (auth) app.use(deny);

          app.useStaticAssets(dirA, { middleware: a, native });
          app.useStaticAssets(dirB, { middleware: b, native });
          const server = await listenLocal(app);

          try {
            const label = { native, a, b, auth };
            const want = auth && a ? '401 denied' : '200 A';
            const show = async (res: Response) => `${res.status} ${await res.text()}`;
            const got = [
              await show(await fetch(new URL('/same.txt', server.url))),
              await show(await fetch(new URL('/s%61me.txt', server.url))),
              await show(await app.handle('/same.txt')),
            ];

            expect({ ...label, got }).toEqual({ ...label, got: [want, want, want] });
          } finally {
            await app.close();
          }
        }
      }
    }
  });

  test("a later directory doesn't go native over an earlier one's symlink", async () => {
    const [dirA, dirB] = [fixture(), fixture()];

    // dirA's data.json is a symlink (served by JavaScript); dirB's becomes a regular file.
    unlinkSync(join(dirB, 'data.json'));
    writeFileSync(join(dirB, 'data.json'), 'B');
    @Module({})
    class AppModule {}
    const app = await Bunavel.create(AppModule);

    app.useStaticAssets(dirA);
    app.useStaticAssets(dirB);
    const server = await listenLocal(app);

    try {
      expect(await (await fetch(new URL('/data.json', server.url))).text()).toBe('{}');
    } finally {
      await app.close();
    }
  });
});
