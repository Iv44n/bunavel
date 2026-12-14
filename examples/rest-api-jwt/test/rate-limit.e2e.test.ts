import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { request } from 'bunavel/testing';
import { PG_URL, bearer, bootApp, signUp, type TestApp } from './support/app';

describe.skipIf(!PG_URL)('rate limiting on /auth (e2e, TEST_PG_URL)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await bootApp({ AUTH_RATE_LIMIT: '3', TOKEN_RATE_LIMIT: '5' });
  });

  afterAll(() => t.close());

  test('the fourth sign-in attempt in a minute gets 429 with Retry-After', async () => {
    const tokens = await signUp(t.app, 'ada@example.com');
    const guess = { email: 'ada@example.com', password: 'guess guess' };

    for (let attempt = 1; attempt <= 3; attempt++) {
      await request(t.app).post('/auth/sign-in').send(guess).expect(401);
    }

    const res = await request(t.app).post('/auth/sign-in').send(guess).expect(429);

    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    // Even the right password waits now.
    await request(t.app)
      .post('/auth/sign-in')
      .send({ ...guess, password: 'correct horse battery' })
      .expect(429);
    // The profile and the notes aren't limited.
    await request(t.app).get('/auth/me').set(bearer(tokens)).expect(200);
    await request(t.app).get('/notes').set(bearer(tokens)).expect(200);
  });

  test('refresh has a looser limit of its own', async () => {
    const refresh = () => request(t.app).post('/auth/refresh').send({ refreshToken: 'nope' });

    for (let attempt = 1; attempt <= 5; attempt++) await refresh().expect(401);

    await refresh().expect(429);
  });
});
