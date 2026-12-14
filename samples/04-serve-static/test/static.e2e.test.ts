import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { Bunavel } from 'bunavel';
import { Test, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { PUBLIC_DIR, setupApp } from '../src/app.setup';

const compile = async () => setupApp(await Test.createTestingModule(AppModule).compile());

describe('useStaticAssets() (in-process)', () => {
  test('index.html answers / and assets get their content type', async () => {
    await using app = await compile();

    const page = await request(app)
      .get('/')
      .expect(200)
      .expect('content-type', /text\/html/)
      .text();

    expect(page).toContain('<h1>Served from ./public</h1>');

    await request(app)
      .get('/css/style.css')
      .expect(200)
      .expect('content-type', /text\/css/);
    await request(app)
      .get('/js/app.js')
      .expect(200)
      .expect('content-type', /javascript/);
  });

  test('a second folder under a prefix', async () => {
    await using app = await compile();

    await request(app)
      .get('/downloads/price-list.txt')
      .expect(200, 'tuna 3.50\nsalmon 4.20\n')
      .expect('cache-control', 'public, max-age=0');
  });

  test('routes win over files, and misses get the JSON 404', async () => {
    await using app = await compile();

    await request(app)
      .get('/api/time')
      .expect(200)
      .expect((res) => expect(res.body).toHaveProperty('now'));
    await request(app).get('/missing.png').expect(404);
    await request(app).post('/css/style.css').expect(404); // files answer GET and HEAD only
  });

  test('ETag revalidation answers 304', async () => {
    await using app = await compile();

    const first = await request(app).get('/css/style.css').expect(200);
    const etag = first.headers.get('etag');

    expect(etag).toMatch(/^W\/"/);
    await request(app)
      .get('/css/style.css')
      .set('if-none-match', etag ?? '')
      .expect(304);
  });

  test('traversal and dotfiles are refused', async () => {
    await using app = await compile();

    // public/.secret exists on disk; dotfiles are never served.
    expect(await Bun.file(join(PUBLIC_DIR, '.secret')).exists()).toBe(true);
    await request(app).get('/.secret').expect(404);
    await request(app).get('/downloads/..%2Fpackage.json').expect(404);
  });
});

describe('useStaticAssets() (served by Bun)', () => {
  test('listen() registers the files as native routes', async () => {
    const app = setupApp(await Bunavel.create(AppModule));
    const server = await app.listen(0);

    try {
      const res = await fetch(new URL('/downloads/price-list.txt', server.url));

      expect(res.status).toBe(200);
      expect(await res.text()).toBe('tuna 3.50\nsalmon 4.20\n');

      const range = await fetch(new URL('/downloads/price-list.txt', server.url), {
        headers: { range: 'bytes=0-3' },
      });

      expect(range.status).toBe(206);
      expect(await range.text()).toBe('tuna');
      expect((await fetch(new URL('/.secret', server.url))).status).toBe(404);
    } finally {
      await app.close();
    }
  });
});
