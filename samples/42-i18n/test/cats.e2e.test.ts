import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

type Issue = { path: string; message: string };

describe('i18n (e2e)', () => {
  let app: TestingModule;

  beforeAll(async () => {
    app = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await app.init();
  });

  afterAll(() => app?.close());

  test('the language comes from ?lang, then Accept-Language, then English', async () => {
    await request(app)
      .get('/greeting?name=Ada')
      .expect(200, { lang: 'en', message: 'Hello, Ada!' });
    await request(app)
      .get('/greeting?name=Ada')
      .set('accept-language', 'fr-CH, fr;q=0.9, en;q=0.8')
      .expect(200, { lang: 'fr', message: 'Bonjour, Ada !' });
    await request(app)
      .get('/greeting?name=Ada&lang=fr')
      .set('accept-language', 'en')
      .expect(200, { lang: 'fr', message: 'Bonjour, Ada !' });
    // No catalog for German: the fallback language answers.
    await request(app)
      .get('/greeting?name=Ada')
      .set('accept-language', 'de')
      .expect(200, { lang: 'en', message: 'Hello, Ada!' });
  });

  test('plurals pick the branch for the count', async () => {
    const summary = async (lang: string) =>
      (await request(app).get(`/cats?lang=${lang}`).expect(200).json<{ summary: string }>())
        .summary;

    expect(await summary('en')).toBe('No cats in the shelter');
    expect(await summary('fr')).toBe('Aucun chat au refuge');

    await request(app).post('/cats').send({ name: 'Tom', age: 3 }).expect(201);
    expect(await summary('en')).toBe('1 cat in the shelter');
    expect(await summary('fr')).toBe('1 chat au refuge');

    await request(app)
      .post('/cats?lang=fr')
      .send({ name: 'Félix', age: 0 })
      .expect(201, {
        cat: { id: 2, name: 'Félix', age: 0 },
        message: 'Félix est arrivé au refuge',
      });
    expect(await summary('en')).toBe('2 cats in the shelter');
    expect(await summary('fr')).toBe('2 chats au refuge');
  });

  test('numbers are formatted in the locale asked for', async () => {
    const fee = async (lang: string) =>
      (
        await request(app)
          .get('/cats/2/fee')
          .set('accept-language', lang)
          .expect(200)
          .json<{ message: string }>()
      ).message;

    expect(await fee('en')).toBe('Adoption fee for Félix: €120.00');
    // French puts the symbol last, after a no-break space.
    expect(await fee('fr')).toBe("Frais d'adoption pour Félix : 120,00\u00a0€");
  });

  test('exception messages are translated too', async () => {
    await request(app)
      .get('/cats/99?lang=fr')
      .expect(404)
      .expect((res) => expect(res.body).toMatchObject({ message: 'Chat 99 introuvable' }));
  });

  test('validation messages are answered in the request language', async () => {
    const issues = async (body: object, lang: string) => {
      const res = await request(app)
        .post('/cats')
        .set('accept-language', lang)
        .send(body)
        .expect(400)
        .json<{ issues: Issue[] }>();

      return Object.fromEntries(res.issues.map((i) => [i.path, i.message]));
    };

    expect(await issues({ name: 'Al', age: -1 }, 'en')).toEqual({
      name: 'name needs at least 3 characters',
      age: 'age must be at least 0',
    });
    expect(await issues({ name: 'Al', age: -1 }, 'fr')).toEqual({
      name: 'name : au moins 3 caractères',
      age: 'age doit être au moins 0',
    });
    expect(await issues({ name: 'Tom' }, 'fr')).toEqual({
      age: 'age est absent ou du mauvais type',
    });
  });
});
