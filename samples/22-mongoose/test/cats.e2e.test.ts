import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { getConnectionToken } from 'bunavel/mongoose';
import { Test, request, type TestingModule } from 'bunavel/testing';
import type { Connection } from 'mongoose';
import { AppModule } from '../src/app.module';

/*
 * Against a MongoDB replica set (TEST_MONGO_URL), since transactions need one. The test uses its
 * own database, sample_22_mongoose_<pid> (so two runs at once don't share one), and drops it at
 * the end.
 */
const MONGO_URL = process.env.TEST_MONGO_URL;
const savedMongoUrl = process.env.MONGO_URL;

type Owner = { _id: string; name: string; catCount: number };
type Cat = { _id: string; name: string; age: number; owner: string | null };

const missingId = '000000000000000000000000';

describe.skipIf(!MONGO_URL)('cats API on MongoDB (TEST_MONGO_URL)', () => {
  let app: TestingModule;

  beforeAll(async () => {
    const url = new URL(MONGO_URL!);

    url.pathname = `/sample_22_mongoose_${process.pid}`;
    process.env.MONGO_URL = url.href;
    app = await Test.createTestingModule(AppModule).compile();
    await app.init();
    await app.get<Connection>(getConnectionToken()).dropDatabase();
  });

  afterAll(async () => {
    await app?.get<Connection>(getConnectionToken()).dropDatabase();
    await app?.close();

    if (savedMongoUrl === undefined) delete process.env.MONGO_URL;
    else process.env.MONGO_URL = savedMongoUrl;
  });

  test('creates, reads, updates and deletes a cat', async () => {
    const tom = await request(app)
      .post('/cats')
      .send({ name: 'Tom', age: 3 })
      .expect(201)
      .json<Cat>();

    expect(tom).toEqual({ _id: expect.any(String), name: 'Tom', age: 3, owner: null });
    await request(app).get(`/cats/${tom._id}`).expect(200, tom);
    await request(app)
      .patch(`/cats/${tom._id}`)
      .send({ age: 4 })
      .expect(200, { ...tom, age: 4 });
    expect(await request(app).get('/cats').expect(200).json<Cat[]>()).toContainEqual({
      ...tom,
      age: 4,
    });
    await request(app).delete(`/cats/${tom._id}`).expect(204);
    await request(app).get(`/cats/${tom._id}`).expect(404);
  });

  test('rejects an invalid body or id', async () => {
    await request(app).post('/cats').send({ name: '', age: -1 }).expect(400);
    await request(app).get('/cats/not-an-id').expect(400);
  });

  test('adopt updates the cat and the owner in one transaction', async () => {
    const ada = await request(app).post('/owners').send({ name: 'Ada' }).expect(201).json<Owner>();
    const cat = await request(app)
      .post('/cats')
      .send({ name: 'Felix', age: 2 })
      .expect(201)
      .json<Cat>();

    await request(app)
      .post(`/cats/${cat._id}/adopt`)
      .send({ ownerId: ada._id })
      .expect(200, { ...cat, owner: ada._id });
    await request(app)
      .get(`/owners/${ada._id}`)
      .expect(200, { ...ada, catCount: 1 });
  });

  test('an unknown cat rolls back the owner update', async () => {
    const bob = await request(app).post('/owners').send({ name: 'Bob' }).expect(201).json<Owner>();

    await request(app).post(`/cats/${missingId}/adopt`).send({ ownerId: bob._id }).expect(404);
    await request(app).get(`/owners/${bob._id}`).expect(200, bob);
  });

  test('an unknown owner is a 404', async () => {
    const cat = await request(app)
      .post('/cats')
      .send({ name: 'Garfield', age: 5 })
      .expect(201)
      .json<Cat>();

    await request(app).post(`/cats/${cat._id}/adopt`).send({ ownerId: missingId }).expect(404);
    await request(app).get(`/cats/${cat._id}`).expect(200, cat);
  });
});
