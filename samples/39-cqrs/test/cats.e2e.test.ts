import { afterAll, beforeAll, expect, test } from 'bun:test';
import { EventBus } from 'bunavel/cqrs';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

type Cat = { id: number; name: string; owner?: string };
type WelcomePack = { catId: number; owner: string; sentAt: string };

let app: TestingModule;

beforeAll(async () => {
  app = await Test.createTestingModule({ imports: [AppModule] }).compile();
  await app.init();
});

afterAll(async () => {
  await app?.close();
});

/** Waits for event handlers, sagas and the commands they sent. */
const settle = () => app.get(EventBus).idle();

const createCat = (name: string) =>
  request(app).post('/cats').send({ name }).expect(201).json<Cat>();

test('commands write, queries read', async () => {
  const tom = await createCat('Tom');

  expect(tom).toEqual({ id: tom.id, name: 'Tom' });
  await request(app).get(`/cats/${tom.id}`).expect(200, tom);
  await request(app).get('/cats/999').expect(404);
  await request(app).post('/cats').send({ name: '' }).expect(400);
});

test('an adoption is published, kept in the history, and the saga sends a welcome pack', async () => {
  const kit = await createCat('Kit');

  await request(app)
    .post(`/cats/${kit.id}/adopt`)
    .send({ owner: 'Ann' })
    .expect(200, { id: kit.id, name: 'Kit', owner: 'Ann' });
  await settle();

  await request(app)
    .get(`/cats/${kit.id}/history`)
    .expect(200, [{ type: 'CatAdopted', catId: kit.id, owner: 'Ann' }]);

  const packs = await request(app).get('/welcome-packs').expect(200).json<WelcomePack[]>();

  expect(packs.filter((p) => p.catId === kit.id).map((p) => p.owner)).toEqual(['Ann']);
});

test('a refused adoption records and publishes nothing', async () => {
  const max = await createCat('Max');

  await request(app).post(`/cats/${max.id}/adopt`).send({ owner: 'Bo' }).expect(200);
  await request(app)
    .post(`/cats/${max.id}/adopt`)
    .send({ owner: 'Cy' })
    .expect(409, { statusCode: 409, message: 'Max already has a home' });
  await settle();

  const packs = await request(app).get('/welcome-packs').json<WelcomePack[]>();

  expect(packs.filter((p) => p.catId === max.id).map((p) => p.owner)).toEqual(['Bo']);
  await request(app).post('/cats/999/adopt').send({ owner: 'Bo' }).expect(404);
});

test('renaming to the same name publishes nothing', async () => {
  const leo = await createCat('Leo');

  await request(app).patch(`/cats/${leo.id}`).send({ name: 'Leo' }).expect(200);
  await request(app)
    .patch(`/cats/${leo.id}`)
    .send({ name: 'Leon' })
    .expect(200, { id: leo.id, name: 'Leon' });
  await settle();
  await request(app)
    .get(`/cats/${leo.id}/history`)
    .expect(200, [{ type: 'CatRenamed', catId: leo.id, name: 'Leon' }]);
});

test('ListCats filters the cats still looking for a home', async () => {
  const cats = await request(app).get('/cats?available=true').expect(200).json<Cat[]>();

  expect(cats.length).toBeGreaterThan(0);
  expect(cats.every((cat) => cat.owner === undefined)).toBe(true);
});
