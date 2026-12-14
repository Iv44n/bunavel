import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/app.setup';

type ErrorBody = { type: string; errors: { location: string; field: string; message: string }[] };

const key = { 'idempotency-key': '0193b6f2-6c1e-7cc0-8a5e-3f1c2d4e5f60' };
const ada = {
  email: '  Ada@Example.COM ',
  name: 'Ada',
  password: 'correct horse',
  confirmPassword: 'correct horse',
  birthday: '1815-12-10',
};

let app: TestingModule;

beforeEach(async () => {
  app = setupApp(await Test.createTestingModule(AppModule).compile());
});

afterEach(() => app.close());

describe('body schemas', () => {
  test('transforms, defaults and drops confirmPassword', async () => {
    await request(app).post('/users').set(key).send(ada).expect(201, {
      id: 1,
      email: 'ada@example.com',
      name: 'Ada',
      birthday: '1815-12-10',
      role: 'member',
      tags: [],
    });
  });

  test('every problem comes back in the custom 422 shape', async () => {
    const body = await request(app)
      .post('/users')
      .set(key)
      .send({ email: 'nope', name: 'A', password: 'short', confirmPassword: 'x', birthday: 'soon' })
      .expect(422)
      .json<ErrorBody>();

    expect(body.type).toBe('validation_error');
    expect(body.errors).toEqual([
      { location: 'body', field: 'email', message: 'Enter a valid email address' },
      { location: 'body', field: 'name', message: 'Name must be at least 2 characters' },
      { location: 'body', field: 'password', message: 'Password must be at least 8 characters' },
      { location: 'body', field: 'birthday', message: 'Invalid ISO date' },
      { location: 'body', field: 'confirmPassword', message: 'Passwords do not match' },
    ]);
  });

  test('a cross-field refinement is reported on its field', async () => {
    const body = await request(app)
      .post('/users')
      .set(key)
      .send({ ...ada, confirmPassword: 'something else' })
      .expect(422)
      .json<ErrorBody>();

    expect(body.errors).toEqual([
      { location: 'body', field: 'confirmPassword', message: 'Passwords do not match' },
    ]);
  });

  test('other HTTP errors keep their default response', async () => {
    await request(app).post('/users').set(key).send(ada).expect(201);
    await request(app)
      .post('/users')
      .set(key)
      .send(ada)
      .expect(409, { statusCode: 409, message: 'ada@example.com is already registered' });
  });

  test('a discriminated union picks the shape from `method`', async () => {
    await request(app)
      .post('/payments')
      .send({
        amount: 12.5,
        currency: 'EUR',
        source: { method: 'card', cardNumber: '4242424242424242', expiry: '12/29' },
      })
      .expect(201, { status: 'accepted', summary: '12.50 EUR via card ending 4242' });

    const body = await request(app)
      .post('/payments')
      .send({ amount: 5, currency: 'EUR', source: { method: 'card', cardNumber: '42' } })
      .expect(422)
      .json<ErrorBody>();

    expect(body.errors.map((error) => error.field)).toEqual(['source.cardNumber', 'source.expiry']);
  });
});

describe('headers, params and query', () => {
  test('a header schema checks the header', async () => {
    const body = await request(app)
      .post('/users')
      .set('idempotency-key', 'abc')
      .send(ada)
      .expect(422)
      .json<ErrorBody>();

    expect(body.errors).toEqual([
      { location: 'headers', field: 'idempotency-key', message: 'idempotency-key must be a UUID' },
    ]);
  });

  test('params are coerced to numbers', async () => {
    await request(app).post('/users').set(key).send(ada).expect(201);
    await request(app)
      .get('/users/1')
      .expect(200)
      .expect((res) =>
        expect(res.body).toMatchObject({ id: 1, name: 'Ada', birthday: '1815-12-10' }),
      );
    await request(app)
      .get('/users/0')
      .expect(422)
      .expect((res) =>
        expect(res.body).toMatchObject({ errors: [{ location: 'params', field: 'id' }] }),
      );
  });

  test('query values get coerced, bounded and defaulted', async () => {
    await request(app).get('/users').expect(200, { page: 1, perPage: 10, data: [] });
    await request(app)
      .get('/users')
      .query({ page: '2', perPage: '5' })
      .expect(200, { page: 2, perPage: 5, data: [] });

    const body = await request(app)
      .get('/users')
      .query({ perPage: '500', sort: 'age' })
      .expect(422)
      .json<ErrorBody>();

    expect(body.errors.map((error) => `${error.location}.${error.field}`)).toEqual([
      'query.perPage',
      'query.sort',
    ]);
  });
});
