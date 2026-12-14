import { describe, expect, test } from 'bun:test';
import { Test, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { parseVersioningType, setupApp, type VersioningType } from '../src/app.setup';

const names = ['Tom', 'Kitty', 'Felix'];
const tom = { id: 1, name: 'Tom', breed: 'Tabby' };

const compile = async (type: VersioningType) =>
  setupApp(await Test.createTestingModule(AppModule).compile(), type);

describe('URI versioning', () => {
  test('each version is a path of its own', async () => {
    await using app = await compile('uri');

    await request(app).get('/v1/cats').expect(200, names);
    await request(app)
      .get('/v2/cats')
      .expect((res) => expect(res.body).toMatchObject({ version: '2', data: [tom, {}, {}] }));
    await request(app)
      .get('/v3/cats')
      .expect((res) => expect(res.body).toMatchObject({ version: '3' }));
  });

  test('neutral and unversioned routes have no version segment; unknown versions 404', async () => {
    await using app = await compile('uri');

    await request(app).get('/cats/1').expect(200, tom);
    await request(app).get('/health').expect(200, { status: 'ok' });
    await request(app).get('/v9/cats').expect(404);
    await request(app).get('/cats').expect(404); // versioned: only under /v1, /v2, /v3
  });
});

describe('header versioning', () => {
  test('X-API-Version picks the handler; no header is the default version', async () => {
    await using app = await compile('header');

    await request(app).get('/cats').expect(200, names);
    await request(app).get('/cats').set('x-api-version', '1').expect(200, names);
    await request(app)
      .get('/cats')
      .set('x-api-version', '2')
      .expect((res) => expect(res.body).toMatchObject({ version: '2' }));
  });

  test('a version nobody serves falls through to the neutral handler or a 404', async () => {
    await using app = await compile('header');

    await request(app).get('/cats/1').set('x-api-version', '9').expect(200, tom);
    await request(app).get('/cats').set('x-api-version', '9').expect(404);
    await request(app).get('/cats').set('x-api-version', 'v2').expect(404); // compared as sent
  });
});

describe('media-type versioning', () => {
  test('the v= parameter of Accept names the version', async () => {
    await using app = await compile('media-type');

    await request(app).get('/cats').set('accept', 'application/json').expect(200, names);
    await request(app)
      .get('/cats')
      .set('accept', 'application/json;v=3')
      .expect((res) => expect(res.body).toMatchObject({ version: '3' }));
  });
});

describe('custom versioning', () => {
  test('the extractor accepts a leading v and a preference list', async () => {
    await using app = await compile('custom');

    await request(app)
      .get('/cats')
      .set('x-api-version', 'v2')
      .expect((res) => expect(res.body).toMatchObject({ version: '2' }));
    // 7 has no handler, so the next preference, 3, answers.
    await request(app)
      .get('/cats')
      .set('x-api-version', '7, v3')
      .expect((res) => expect(res.body).toMatchObject({ version: '3' }));
    await request(app).get('/cats').expect(200, names);
  });
});

describe('VERSIONING', () => {
  test('known types parse; anything else is refused', () => {
    expect(parseVersioningType('media-type')).toBe('media-type');
    expect(() => parseVersioningType('query')).toThrow('Unknown VERSIONING "query"');
  });
});
