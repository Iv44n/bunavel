import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel, type Application } from 'bunavel';
import { request } from 'bunavel/testing';
import { AppModule, configureApp } from '../src/app.module';
import { AUTH } from '../src/auth/auth.module';
import { grantAdmin } from '../src/auth/grant-admin';

let app: Application;

/** The session cookie from a sign-up or sign-in response, ready for a `cookie` header. */
const cookieOf = (res: { headers: Headers }) =>
  res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');

async function signUp(email: string, name: string): Promise<string> {
  const res = await request(app)
    .post('/api/auth/sign-up/email')
    .send({ email, name, password: 'correct horse battery' })
    .expect(200);

  return cookieOf(res);
}

beforeAll(async () => {
  process.env.AUTH_DATABASE = ':memory:';
  app = configureApp(await Bunavel.create(AppModule));
  await app.init();
});

afterAll(() => app.close());

describe('sign-up, sign-in and the session', () => {
  test('a protected route answers 401 without a session', async () => {
    await request(app).get('/me').expect(401);
  });

  test('sign-up starts a session that resolves ctx.user', async () => {
    const cookie = await signUp('ada@example.com', 'Ada');
    const me = await request(app).get('/me').set('cookie', cookie).expect(200).json();

    expect(me).toMatchObject({ email: 'ada@example.com', name: 'Ada', role: 'user' });
  });

  test('sign-in with the right password, refused with a wrong one', async () => {
    await request(app)
      .post('/api/auth/sign-in/email')
      .send({ email: 'ada@example.com', password: 'wrong password!' })
      .expect(401);

    const res = await request(app)
      .post('/api/auth/sign-in/email')
      .send({ email: 'ada@example.com', password: 'correct horse battery' })
      .expect(200);

    await request(app).get('/me').set('cookie', cookieOf(res)).expect(200);
  });

  test('a role sent in the sign-up body is refused', async () => {
    await request(app)
      .post('/api/auth/sign-up/email')
      .send({
        email: 'mallory@example.com',
        name: 'Mallory',
        password: 'correct horse battery',
        role: 'admin',
      })
      .expect(400, { message: 'role is not allowed to be set', code: 'FIELD_NOT_ALLOWED' });
    await request(app)
      .post('/api/auth/sign-in/email')
      .send({ email: 'mallory@example.com', password: 'correct horse battery' })
      .expect(401);
  });

  test('a cross-site write with the session cookie is refused', async () => {
    const cookie = await signUp('victim@example.com', 'Victim');

    await request(app)
      .post('/cats')
      .set({ cookie, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })
      .send({ name: 'Planted' })
      .expect(403);
  });

  test('sign-out ends the session', async () => {
    const cookie = await signUp('temp@example.com', 'Temp');

    await request(app).post('/api/auth/sign-out').set('cookie', cookie).expect(200);
    await request(app).get('/me').set('cookie', cookie).expect(401);
  });
});

describe('protected routes and roles', () => {
  let grace: string;
  let linus: string;
  let admin: string;

  beforeAll(async () => {
    grace = await signUp('grace@example.com', 'Grace');
    linus = await signUp('linus@example.com', 'Linus');
    admin = await signUp('admin@example.com', 'Admin');
    // Out of band, as `bun run make-admin admin@example.com` does.
    await grantAdmin(app.get(AUTH), 'admin@example.com');
  });

  test('a public route works with or without a user', async () => {
    const cat = await request(app)
      .post('/cats')
      .set('cookie', grace)
      .send({ name: 'Tom' })
      .expect(201)
      .json<{ id: number }>();

    await request(app).post('/cats').send({ name: 'Nope' }).expect(401);
    expect(await request(app).get('/cats').expect(200).json()).toEqual([{ ...cat, mine: false }]);
    expect(await request(app).get('/cats').set('cookie', grace).json()).toEqual([
      { ...cat, mine: true },
    ]);
  });

  test('only the owner or an admin may change a cat', async () => {
    const { id } = await request(app)
      .post('/cats')
      .set('cookie', grace)
      .send({ name: 'Felix' })
      .json<{ id: number }>();

    await request(app).patch(`/cats/${id}`).set('cookie', linus).send({ name: 'Mine' }).expect(403);
    await request(app)
      .patch(`/cats/${id}`)
      .set('cookie', grace)
      .send({ name: 'Felix II' })
      .expect(200);
    await request(app)
      .patch(`/cats/${id}`)
      .set('cookie', admin)
      .send({ name: 'Felix III' })
      .expect(200);
    await request(app).delete(`/cats/${id}`).set('cookie', linus).expect(403);
    await request(app).delete(`/cats/${id}`).set('cookie', grace).expect(204);
  });

  test('@Roles("admin"): 401 anonymous, 403 for a user, allowed for an admin', async () => {
    await request(app).delete('/cats').expect(401);
    await request(app).delete('/cats').set('cookie', grace).expect(403);
    await request(app).delete('/cats').set('cookie', admin).expect(204);
    expect(await request(app).get('/cats').json()).toEqual([]);
  });
});
