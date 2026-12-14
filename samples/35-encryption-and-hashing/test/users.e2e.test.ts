import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Bunavel, type Application } from 'bunavel';
import { request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { UsersService } from '../src/users/users.service';

let app: Application;
const ada = { email: 'Ada@Example.com', password: 'correct horse battery', taxId: '123-45-6789' };

beforeAll(async () => {
  app = await Bunavel.create(AppModule);
  await app.init();
});

afterAll(() => app.close());

test('sign-up stores only a hash, an index and encrypted tokens', async () => {
  const user = await request(app)
    .post('/users')
    .send(ada)
    .expect(201)
    .json<{ id: string; email: string; taxId: string }>();

  expect(user).toMatchObject({ email: 'ada@example.com', taxId: '***-**-6789' });

  const row = app.get(UsersService).rows.get(user.id)!;

  expect(row.passwordHash).toStartWith('$argon2id$');
  expect(row.email).toStartWith('v1.2026.');
  expect(row.taxId).not.toContain('6789');
  expect(row.emailIndex).toMatch(/^[\w-]{43}$/);
});

test('login verifies the password', async () => {
  await request(app)
    .post('/users/login')
    .send({ email: 'ada@example.com', password: ada.password })
    .expect(200);
  await request(app)
    .post('/users/login')
    .send({ email: 'ada@example.com', password: 'wrong password' })
    .expect(401);
});

test('a blind index finds the row by email, whatever the case', async () => {
  const found = await request(app)
    .get('/users/by-email')
    .query({ email: 'ADA@example.com' })
    .expect(200)
    .json<{ email: string }>();

  expect(found.email).toBe('ada@example.com');
  await request(app).get('/users/by-email').query({ email: 'bob@example.com' }).expect(404);
});

test('the same email twice is a conflict', async () => {
  await request(app).post('/users').send(ada).expect(409);
});
