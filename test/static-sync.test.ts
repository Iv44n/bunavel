import { describe, expect, test } from 'bun:test';
import { mkdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Bunavel, Controller, Head, Module, requestId, type Ctx } from 'bunavel';
import { DirWatcher } from '../packages/http/src/http/static/dir-watcher';
import { StaticLookup } from '../packages/http/src/http/static/static-lookup';
import { Empty, eventually, fixture, jsCalls, live } from './fixtures/static-files';
import { listenLocal } from './fixtures/listen';

describe('native routes follow the disk', () => {
  test('a changed file gets a new ETag, a new file becomes native, a deleted one a 404', async () => {
    const pub = fixture();
    const { app, at } = await live(pub);

    try {
      const etag = (await at('/static/app.js')).headers.get('etag');

      writeFileSync(join(pub, 'app.js'), 'console.log("a longer body")');
      await eventually(async () => {
        const res = await at('/static/app.js');

        expect(res.headers.get('etag')).not.toBe(etag);
        expect(await res.text()).toBe('console.log("a longer body")');
      });
      writeFileSync(join(pub, 'late.txt'), 'late');
      await eventually(async () => {
        expect(await jsCalls(async () => void (await at('/static/late.txt')).text())).toBe(0);
      });
      unlinkSync(join(pub, 'late.txt'));
      await eventually(async () => expect((await at('/static/late.txt')).status).toBe(404));
    } finally {
      await app.close();
    }
  });

  test('a file replaced by a symlink out of the directory stops being served', async () => {
    const pub = fixture();
    const { app, at } = await live(pub);

    try {
      expect(await (await at('/static/app.js')).text()).toBe('console.log(1)');
      unlinkSync(join(pub, 'app.js'));
      symlinkSync(join(dirname(pub), 'secret.txt'), join(pub, 'app.js'));
      await eventually(async () => {
        const res = await at('/static/app.js');

        expect(res.status).toBe(404);
        expect(await res.text()).not.toContain('secret');
      });
    } finally {
      await app.close();
    }
  });

  test('a directory symlink re-pointed by a deploy serves the new release', async () => {
    const root = dirname(fixture());

    for (const [name, body] of <Array<[string, string]>>[
      ['rel1', 'v1'],
      ['rel2', 'v2'],
    ]) {
      mkdirSync(join(root, name));
      writeFileSync(join(root, name, 'v.txt'), body!);
    }

    writeFileSync(join(root, 'rel2', 'only2.txt'), 'only2');
    symlinkSync(join(root, 'rel1'), join(root, 'current'));

    for (const native of [true, false]) {
      const app = await Bunavel.create(Empty);

      app.useStaticAssets(join(root, 'current'), { prefix: '/static', native });
      const server = await listenLocal(app);
      const text = async (p: string) => (await fetch(new URL(p, server.url))).text();

      try {
        expect(await text('/static/v.txt')).toBe('v1');
        unlinkSync(join(root, 'current'));
        symlinkSync(join(root, 'rel2'), join(root, 'current'));
        await eventually(async () => {
          expect(await text('/static/v.txt')).toBe('v2');
          expect(await text('/static/only2.txt')).toBe('only2');
        });
      } finally {
        await app.close();
        unlinkSync(join(root, 'current'));
        symlinkSync(join(root, 'rel1'), join(root, 'current'));
      }
    }
  });
});

test('a directory deleted and recreated (rm -rf, then copy) serves its new files', async () => {
  for (const native of [true, false]) {
    const pub = fixture();
    const { app, at } = await live(pub, native);

    try {
      expect((await at('/static/new.txt')).status).toBe(404); // a cached miss
      rmSync(pub, { recursive: true });
      mkdirSync(pub);
      writeFileSync(join(pub, 'app.js'), 'v2');
      writeFileSync(join(pub, 'new.txt'), 'new');
      await eventually(async () => {
        expect(await (await at('/static/app.js')).text()).toBe('v2');
        expect(await (await at('/static/new.txt')).text()).toBe('new');
      });
    } finally {
      await app.close();
    }
  }
});

test('a directory past the native limit warns once; the rest is served from JavaScript', async () => {
  const pub = fixture();

  mkdirSync(join(pub, 'many'));

  for (let i = 0; i < 1100; i++)
    writeFileSync(join(pub, 'many', `f${String(i).padStart(4, '0')}.txt`), 'x');

  const warnings: string[] = [];
  const warn = console.warn;

  console.warn = (m: string) => void warnings.push(m);
  let handle: Awaited<ReturnType<typeof live>> | undefined;

  try {
    handle = await live(pub);
  } finally {
    console.warn = warn;
  }

  try {
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('served natively');
    expect(await jsCalls(async () => void (await handle!.at('/static/app.js')).text())).toBe(0);
    expect(await (await handle!.at('/static/many/f1099.txt')).text()).toBe('x');
  } finally {
    await handle!.app.close();
  }
});

describe('both paths answer alike', () => {
  test('conditional requests: native, JavaScript and app.handle() agree', async () => {
    const pub = fixture();
    const native = await live(pub);
    const js = await live(pub, false);

    try {
      const first = await native.at('/static/app.js');
      const etag = first.headers.get('etag')!;
      const modified = first.headers.get('last-modified')!;

      expect((await js.at('/static/app.js')).headers.get('etag')).toBe(etag);
      const old = 'Tue, 14 Nov 2000 22:13:20 GMT';

      for (const headers of [
        {},
        { 'if-none-match': etag },
        { 'if-none-match': etag.slice(2) },
        { 'if-none-match': `"x", ${etag}` },
        { 'if-none-match': '*' },
        { 'if-none-match': '"nope"' },
        { 'if-none-match': '"nope"', 'if-modified-since': modified },
        { 'if-modified-since': modified },
        { 'if-modified-since': old },
        { 'if-modified-since': 'garbage' },
        { 'if-match': etag },
        { 'if-match': '*' },
        { 'if-match': '"other"' },
        { 'if-unmodified-since': old },
        { 'if-unmodified-since': modified },
        { 'if-unmodified-since': 'garbage' },
        { 'if-match': '*', 'if-unmodified-since': old },
        { 'if-none-match': etag, 'if-unmodified-since': old },
      ] as Record<string, string>[]) {
        const statuses = [
          (await native.at('/static/app.js', { headers })).status,
          (await js.at('/static/app.js', { headers })).status,
          (await js.app.handle('/static/app.js', { headers })).status,
        ];

        expect({ headers, statuses }).toEqual({ headers, statuses: Array(3).fill(statuses[0]) });
      }
    } finally {
      await native.app.close();
      await js.app.close();
    }
  });

  test('a HEAD-only route keeps its HEAD; GET is still the file', async () => {
    @Controller('/static')
    class C {
      @Head('/app.js')
      head(ctx: Ctx<'/app.js'>) {
        ctx.header('x-ctrl', '1');

        return '';
      }
    }
    @Module({ controllers: [C] })
    class Root {}
    const { app, at } = await live(fixture(), undefined, Root);

    try {
      expect((await at('/static/app.js', { method: 'HEAD' })).headers.get('x-ctrl')).toBe('1');
      expect(await (await at('/static/app.js')).text()).toBe('console.log(1)');
    } finally {
      await app.close();
    }
  });
});

describe('the JavaScript path', () => {
  test('a cached file deleted before the watcher reports it is a 404, never a 500', async () => {
    const pub = fixture();
    const { app, at } = await live(pub, false);

    try {
      for (let i = 0; i < 50; i++) {
        writeFileSync(join(pub, `f${i}.txt`), 'x');
        expect((await at(`/static/f${i}.txt`)).status).toBe(200); // now cached
        unlinkSync(join(pub, `f${i}.txt`));
        expect((await at(`/static/f${i}.txt`)).status).toBe(404);
      }
    } finally {
      await app.close();
    }
  });

  test('caches only short keys, and holds at most 1000 misses', async () => {
    const pub = fixture();
    const watcher = new DirWatcher(pub);
    const lookup = new StaticLookup(pub, false, watcher);

    try {
      const long = `a${'x'.repeat(300)}`;

      await lookup.lookup(long, [long.slice(1)], false);
      expect(lookup.cached(long)).toBeUndefined();
      // A stray watcher event (the fixture was just written) clears the cache: retry then.
      await eventually(async () => {
        await lookup.lookup('a/app.js', ['app.js'], false);

        for (let i = 0; i <= 1000; i++) await lookup.lookup(`a/miss${i}`, [`miss${i}`], false);

        expect(lookup.cached('a/miss0')).toBeUndefined();
        expect(lookup.cached('a/miss1000')).toBeNull();
        expect(lookup.cached('a/app.js')).toMatchObject({ kind: 'file', size: 14 }); // hits kept apart
      });
      expect(watcher.root).toBe(realpathSync(pub));
    } finally {
      watcher.close();
    }
  });
});

describe('{ middleware: false }', () => {
  test('serves the directory natively even with app.use() middleware, which skips it', async () => {
    const pub = fixture();

    for (const prefix of ['/static', '/']) {
      const app = await Bunavel.create(Empty);

      app.use(requestId());
      app.useStaticAssets(pub, { prefix, middleware: false });
      const server = await listenLocal(app);
      const base = prefix === '/' ? '' : prefix;

      try {
        let res: Response | undefined;
        const calls = await jsCalls(async () => {
          res = await fetch(new URL(`${base}/app.js`, server.url));
        });

        expect({ prefix, calls }).toEqual({ prefix, calls: 0 });
        expect(res!.headers.get('x-request-id')).toBeNull();
        // Served from JavaScript (a symlink), still without the middleware.
        const linked = await fetch(new URL(`${base}/data.json`, server.url));

        expect(linked.status).toBe(200);
        expect(linked.headers.get('x-request-id')).toBeNull();
        // Everything else still runs it.
        const miss = await fetch(new URL(`${base}/nope.txt`, server.url));

        expect(miss.status).toBe(404);
        expect(miss.headers.get('x-request-id')).not.toBeNull();
      } finally {
        await app.close();
      }
    }
  });
});
