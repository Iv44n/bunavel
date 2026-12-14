import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { createDatabase, dropDatabase, restoreEnv, pushSchema } from './database';

/*
 * Against a real Postgres (TEST_PG_URL). The test creates its own database,
 * sample_23_prisma_<pid>, and drops it at the end.
 */
const PG_URL = process.env.TEST_PG_URL;
// Suffixed with the process id, so two runs at once don't share a database.
const DB_NAME = `sample_23_prisma_${process.pid}`;
const savedDatabaseUrl = process.env.DATABASE_URL;

type Owner = { id: number; name: string; catCount: number };
type Cat = { id: number; name: string; age: number; ownerId: number | null };

describe.skipIf(!PG_URL)('cats API on Prisma (TEST_PG_URL)', () => {
  let app: TestingModule;

  beforeAll(async () => {
    process.env.DATABASE_URL = await createDatabase(PG_URL!, DB_NAME);
    await pushSchema(process.env.DATABASE_URL);
    app = await Test.createTestingModule(AppModule).compile();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await dropDatabase(PG_URL!, DB_NAME);
    restoreEnv('DATABASE_URL', savedDatabaseUrl);
  });

  test('creates, reads, updates and deletes a cat', async () => {
    const tom = await request(app)
      .post('/cats')
      .send({ name: 'Tom', age: 3 })
      .expect(201)
      .json<Cat>();

    expect(tom).toEqual({ id: tom.id, name: 'Tom', age: 3, ownerId: null });
    await request(app).get(`/cats/${tom.id}`).expect(200, tom);
    await request(app)
      .patch(`/cats/${tom.id}`)
      .send({ age: 4 })
      .expect(200, { ...tom, age: 4 });
    expect(await request(app).get('/cats').expect(200).json<Cat[]>()).toContainEqual({
      ...tom,
      age: 4,
    });
    await request(app).delete(`/cats/${tom.id}`).expect(204);
    await request(app)
      .get(`/cats/${tom.id}`)
      .expect(404, { statusCode: 404, message: 'Cat not found' });
    await request(app)
      .delete(`/cats/${tom.id}`)
      .expect(404, { statusCode: 404, message: 'Cat not found' });
    await request(app).patch(`/cats/${tom.id}`).send({ age: 5 }).expect(404);
  });

  test('rejects an invalid body', async () => {
    await request(app).post('/cats').send({ name: '', age: -1 }).expect(400);
  });

  test('adopt updates the cat and the owner in one transaction', async () => {
    const ada = await request(app).post('/owners').send({ name: 'Ada' }).expect(201).json<Owner>();
    const cat = await request(app)
      .post('/cats')
      .send({ name: 'Felix', age: 2 })
      .expect(201)
      .json<Cat>();

    await request(app)
      .post(`/cats/${cat.id}/adopt`)
      .send({ ownerId: ada.id })
      .expect(200, { ...cat, ownerId: ada.id });
    await request(app)
      .get(`/owners/${ada.id}`)
      .expect(200, { ...ada, catCount: 1 });
  });

  test('an unknown cat rolls back the owner update', async () => {
    const bob = await request(app).post('/owners').send({ name: 'Bob' }).expect(201).json<Owner>();

    // update() on a missing cat is Prisma's P2025, answered by PrismaErrors.
    await request(app)
      .post('/cats/999999/adopt')
      .send({ ownerId: bob.id })
      .expect(404, { statusCode: 404, message: 'Cat not found' });
    await request(app).get(`/owners/${bob.id}`).expect(200, bob);
  });

  test('an unknown owner is a 404', async () => {
    const cat = await request(app)
      .post('/cats')
      .send({ name: 'Garfield', age: 5 })
      .expect(201)
      .json<Cat>();

    await request(app)
      .post(`/cats/${cat.id}/adopt`)
      .send({ ownerId: 999_999 })
      .expect(404, { statusCode: 404, message: 'Owner not found' });
    await request(app).get(`/cats/${cat.id}`).expect(200, cat);
  });
});
