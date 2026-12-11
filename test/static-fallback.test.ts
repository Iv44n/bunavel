import { describe, expect, test } from 'bun:test';
import { symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eventually, fixture, jsCalls, live, raw } from './fixtures/static-files';

describe('static files from JavaScript (the fallback path)', () => {
  test('native: false sends weak ETags and answers If-None-Match', async () => {
    const { app, at } = await live(fixture(), false);

    try {
      let res: Response | undefined;

      expect(await jsCalls(async () => void (res = await at('/static/app.js')))).toBeGreaterThan(0);
      const etag = res!.headers.get('etag')!;

      expect(etag).toMatch(/^W\/"e-[0-9a-f]+"$/);
      expect(res!.headers.get('last-modified')).not.toBeNull();
      expect((await at('/static/app.js', { headers: { 'if-none-match': etag } })).status).toBe(304);
      const part = await at('/static/app.js', { headers: { range: 'bytes=0-6' } });

      expect(part.status).toBe(206);
      expect(await part.text()).toBe('console');
    } finally {
      await app.close();
    }
  });

  test('a cached miss is forgotten once the file is created', async () => {
    const pub = fixture();
    const { app, at } = await live(pub, false);

    try {
      expect((await at('/static/new.txt')).status).toBe(404);
      expect((await at('/static/new.txt')).status).toBe(404); // now cached
      writeFileSync(join(pub, 'new.txt'), 'new');
      await eventually(async () => expect(await (await at('/static/new.txt')).text()).toBe('new'));
    } finally {
      await app.close();
    }
  });

  test('a cached file is forgotten once it is changed or deleted', async () => {
    const pub = fixture();
    const { app, at } = await live(pub, false);

    try {
      const etag = (await at('/static/app.js')).headers.get('etag');

      writeFileSync(join(pub, 'app.js'), 'console.log("changed")');
      await eventually(async () => {
        const res = await at('/static/app.js');

        expect(res.headers.get('etag')).not.toBe(etag);
        expect(await res.text()).toBe('console.log("changed")');
      });
      unlinkSync(join(pub, 'app.js'));
      await eventually(async () => expect((await at('/static/app.js')).status).toBe(404));
    } finally {
      await app.close();
    }
  });

  test('a symlink re-pointed out of the directory after it was served is refused', async () => {
    const pub = fixture();

    symlinkSync(join(pub, 'app.js'), join(pub, 'moving'));

    for (const native of [true, false]) {
      const { app, at } = await live(pub, native);

      try {
        expect(await (await at('/static/moving')).text()).toBe('console.log(1)');
        unlinkSync(join(pub, 'moving'));
        symlinkSync(join(pub, '..', 'secret.txt'), join(pub, 'moving'));
        await eventually(async () => expect((await at('/static/moving')).status).toBe(404));
      } finally {
        await app.close();
        unlinkSync(join(pub, 'moving'));
        symlinkSync(join(pub, 'app.js'), join(pub, 'moving'));
      }
    }
  });
});

describe('both paths refuse what is outside the directory', () => {
  for (const native of [true, false]) {
    test(`traversal, encoded separators, NUL, dotfiles and symlink escapes (native: ${native})`, async () => {
      const { app, server } = await live(fixture(), native);

      try {
        for (const target of [
          '/static/../secret.txt',
          '/static/%2e%2e/secret.txt',
          '/static/docs/%2e%2e/%2e%2e/secret.txt',
          '/static/docs/..%5c..%5csecret.txt',
          '/static/docs%2f..%2f..%2fsecret.txt',
          '/static/app.js%00.txt',
          '/static/.env',
          '/static/%2eenv',
          '/static/.git/config',
          '/static/escape.txt',
          '/static/trap/',
          '/static/visible-link',
        ]) {
          // Twice: the second answer may come from the JavaScript path's cache.
          for (let i = 0; i < 2; i++) {
            const res = await raw(server, target);

            expect({ target, status: res.status }).toEqual({ target, status: 404 });
            expect(res.body).not.toContain('secret');
            expect(res.body).not.toContain('TOKEN');
          }
        }
      } finally {
        await app.close();
      }
    });
  }
});
