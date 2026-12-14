import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Test, type TestingModule, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

// The app from its sources, in-process: the same routes the executable serves.
let app: TestingModule;

beforeAll(async () => {
  app = await Test.createTestingModule(AppModule).compile();
});

afterAll(() => app.close());

test('runs from sources, not as an executable', async () => {
  expect(await request(app).get('/info').json()).toEqual({
    app: 'quotes',
    standalone: false,
    bun: Bun.version,
  });
});

test('lists, creates and finds quotes', async () => {
  expect(await request(app).get('/quotes').json()).toHaveLength(2);

  const quote = await request(app)
    .post('/quotes')
    .send({ text: ' Ship it. ', author: 'Ada' })
    .expect(201)
    .json();

  expect(quote).toEqual({ id: 3, text: 'Ship it.', author: 'Ada' });
  expect(await request(app).get('/quotes/3').json()).toEqual(quote);
  await request(app).get('/quotes/9').expect(404);
  await request(app).post('/quotes').send({ text: '' }).expect(400);
});
