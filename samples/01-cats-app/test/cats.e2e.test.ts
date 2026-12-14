import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test';
import type { Context } from 'bunavel';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { CatsService } from '../src/cats/cats.service';
import type { Cat } from '../src/cats/interfaces/cat.interface';
import { AuthGuard } from '../src/common/guards/auth.guard';

const admin = { authorization: 'Bearer admin-token' };
const user = { authorization: 'Bearer user-token' };
const tom = { name: 'Tom', age: 3, breed: 'Tabby' };
const kitty = { name: 'Kitty', age: 1, breed: 'Siamese' };

// The middleware and interceptor log with console.log: keep the output quiet and inspectable.
let log: ReturnType<typeof spyOn<Console, 'log'>>;

beforeAll(() => {
  log = spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => log.mockClear());

afterAll(() => log.mockRestore());

describe('Cats (e2e)', () => {
  // A fresh app per test, so each test sets up the cats it needs.
  let app: TestingModule;

  beforeEach(async () => {
    app = await Test.createTestingModule(AppModule).compile();
  });

  afterEach(() => app.close());

  const addCat = (cat: typeof tom) => request(app).post('/cats').set(admin).send(cat).expect(201);

  test('an admin creates a cat; anyone reads it', async () => {
    await request(app)
      .post('/cats')
      .set(admin)
      .send(tom)
      .expect(201, { id: 1, ...tom })
      .expect('location', '/cats/1');

    await request(app)
      .get('/cats/1')
      .expect(200, { id: 1, ...tom });
    await request(app)
      .get('/cats')
      .expect(200, [{ id: 1, ...tom }]);
  });

  test('the query schema coerces and bounds limit', async () => {
    await addCat(tom);
    await addCat(kitty);

    await request(app)
      .get('/cats')
      .query({ limit: '1' })
      .expect(200, [{ id: 1, ...tom }]);
    await request(app).get('/cats').query({ limit: '0' }).expect(400);
  });

  test('no token: 401 from AuthGuard, shaped by the filter', async () => {
    const body = await request(app)
      .post('/cats')
      .send(tom)
      .expect(401)
      .json<Record<string, unknown>>();

    expect(body).toMatchObject({
      statusCode: 401,
      message: 'A valid bearer token is required',
      path: '/cats',
    });
    expect(typeof body.timestamp).toBe('string');
  });

  test('the filter keeps the exception headers', async () => {
    await request(app).get('/cats/me').expect(401).expect('www-authenticate', 'Bearer');
  });

  test('the guard sets ctx.user for the handler', async () => {
    await request(app)
      .get('/cats/me')
      .set(user)
      .expect(200, { user: 'Bob', roles: ['user'] });
    await request(app).get('/cats/me').set('authorization', 'Bearer ').expect(401);
  });

  test('a user without the admin role: 403 from RolesGuard', async () => {
    await addCat(tom);

    await request(app)
      .delete('/cats/1')
      .set(user)
      .expect(403)
      .expect((res) => expect(res.body).toMatchObject({ message: 'Forbidden' }));
  });

  test('an invalid body: 400 with the issues kept by the filter', async () => {
    const body = await request(app)
      .post('/cats')
      .set(admin)
      .send({ name: '' })
      .expect(400)
      .json<{ issues: { in: string; path: string }[] }>();

    expect(body.issues.map((issue) => `${issue.in}.${issue.path}`)).toEqual([
      'body.name',
      'body.age',
      'body.breed',
    ]);
  });

  test('params are validated and transformed to a number', async () => {
    await request(app)
      .get('/cats/abc')
      .expect(400)
      .expect((res) => expect(res.body).toMatchObject({ issues: [{ in: 'params', path: 'id' }] }));
    await request(app)
      .get('/cats/99')
      .expect(404)
      .expect((res) => expect(res.body).toMatchObject({ message: 'Cat 99 not found' }));
  });

  test('the interceptor sets x-response-time and the middleware logs each request', async () => {
    await request(app)
      .get('/cats')
      .expect('x-response-time', /^\d+\.\d{2}ms$/);

    const lines = log.mock.calls.map((call) => String(call[0]));

    expect(lines).toContain('--> GET /cats');
    expect(lines).toContain('<-- GET /cats 200');
    expect(lines.some((line) => line.startsWith('[handler] GET /cats '))).toBe(true);
  });

  test('an admin deletes a cat: 204', async () => {
    await addCat(tom);

    await request(app).delete('/cats/1').set(admin).expect(204);
    await request(app).get('/cats/1').expect(404);
  });
});

describe('Cats with overrides', () => {
  class FakeCatsService extends CatsService {
    override findAll(): Cat[] {
      return [{ id: 7, ...tom }];
    }
  }

  // Lets everyone in as a fixed user, so guarded routes can be tested without tokens.
  const fakeAuthGuard = {
    canActivate(ctx: Context) {
      ctx.user = { id: '9', name: 'Test', roles: ['admin'] };

      return true;
    },
  };

  test('a fake service', async () => {
    await using app = await Test.createTestingModule(AppModule)
      .overrideProvider(CatsService)
      .useClass(FakeCatsService)
      .compile();

    await request(app)
      .get('/cats')
      .expect(200, [{ id: 7, ...tom }]);
  });

  test('a fake guard reaches guarded routes without a token', async () => {
    await using app = await Test.createTestingModule(AppModule)
      .overrideGuard(AuthGuard)
      .useValue(fakeAuthGuard)
      .compile();

    await request(app)
      .get('/cats/me')
      .expect(200, { user: 'Test', roles: ['admin'] });
    await request(app).post('/cats').send(tom).expect(201); // RolesGuard sees the fake admin
  });
});
