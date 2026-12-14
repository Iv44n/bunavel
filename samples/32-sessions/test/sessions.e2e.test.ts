import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Bunavel, type Application } from 'bunavel';
import { request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { visit } from './session-flow';

const SECRET = 'test-session-secret-0123456789-0123456789';
let app: Application;

beforeAll(async () => {
  app = await Bunavel.create(AppModule.forRoot({ secrets: [SECRET] }));
  await app.init();
});

afterAll(() => app.close());

test('cart, login, flash and logout with the memory store', async () => {
  await visit(app);
});

test('a wrong password is refused and creates no session', async () => {
  const res = await request(app)
    .post('/auth/login')
    .send({ email: 'ada@example.com', password: 'wrong' })
    .expect(401);

  expect(res.headers.getSetCookie()).toEqual([]);
});

test('a tampered cookie starts a new, empty session', async () => {
  const added = await request(app).post('/cart/BOOK-1').expect(200);
  const cookie = added.headers.getSetCookie()[0]!.split(';')[0]!;
  const tampered = cookie.slice(0, -2) + (cookie.endsWith('AA') ? 'BB' : 'AA');

  await request(app).get('/cart').set('cookie', tampered).expect(200, { items: [] });
});

test('an invalid SKU is refused by the route params schema', async () => {
  await request(app).post('/cart/not valid!').expect(400);
});
