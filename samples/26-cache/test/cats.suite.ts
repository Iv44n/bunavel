import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule, type AppOptions } from '../src/app.module';
import { CatsRepository } from '../src/cats/cats.repository';

type Cat = { id: number; name: string; age: number };

/** The same e2e tests for the memory store and the Redis store. */
export function catsCacheSuite(
  options: () => AppOptions,
  cleanup?: (app: TestingModule) => unknown,
) {
  let app: TestingModule;
  // A faster stand-in for the slow repository, kept here to read its load count.
  const repository = new CatsRepository();

  repository.delayMs = 5;

  beforeAll(async () => {
    app = await Test.createTestingModule({ imports: [AppModule.forRoot(options())] })
      .overrideProvider(CatsRepository)
      .useValue(repository)
      .compile();
    await app.init();
  });

  afterAll(async () => {
    if (app) await cleanup?.(app);

    await app?.close();
  });

  test('the second read is served from the cache', async () => {
    const tom = await request(app)
      .post('/cats')
      .send({ name: 'Tom', age: 3 })
      .expect(201)
      .json<Cat>();
    const loads = repository.loads;

    await request(app).get(`/cats/${tom.id}`).expect('x-cache', 'miss').expect(200, tom);
    await request(app).get(`/cats/${tom.id}`).expect('x-cache', 'hit').expect(200, tom);
    expect(repository.loads).toBe(loads + 1);
  });

  test('an update invalidates the cached cat', async () => {
    const cat = await request(app)
      .post('/cats')
      .send({ name: 'Felix', age: 2 })
      .expect(201)
      .json<Cat>();

    await request(app).get(`/cats/${cat.id}`).expect(200, cat);
    await request(app)
      .patch(`/cats/${cat.id}`)
      .send({ age: 3 })
      .expect(200, { ...cat, age: 3 });
    await request(app)
      .get(`/cats/${cat.id}`)
      .expect('x-cache', 'miss')
      .expect(200, { ...cat, age: 3 });
  });

  test('a delete invalidates it too, and a missing cat is not cached', async () => {
    const cat = await request(app)
      .post('/cats')
      .send({ name: 'Garfield', age: 5 })
      .expect(201)
      .json<Cat>();

    await request(app).get(`/cats/${cat.id}`).expect(200);
    await request(app).delete(`/cats/${cat.id}`).expect(204);
    const loads = repository.loads;

    await request(app).get(`/cats/${cat.id}`).expect(404);
    await request(app).get(`/cats/${cat.id}`).expect(404);
    expect(repository.loads).toBe(loads + 2);
  });
}
