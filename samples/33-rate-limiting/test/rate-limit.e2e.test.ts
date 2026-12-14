import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Bunavel, type Application } from 'bunavel';
import { request } from 'bunavel/testing';
import { AppModule, configureApp } from '../src/app.module';

let app: Application;

// A fresh app (fresh counts) per test. app.handle() has no client IP, so every request without
// a known API key shares one "IP" bucket.
beforeEach(async () => {
  const config = { apiKeys: ['key-a', 'key-b'], internalToken: 'let-me-in' };

  app = configureApp(await Bunavel.create(AppModule.forRoot(config)));
  await app.init();
});

afterEach(() => app.close());

const get = (path: string, key?: string) => {
  const req = request(app).get(path);

  return key === undefined ? req : req.set('x-api-key', key);
};

test('the burst limit: 3 requests a second, then 429 with Retry-After', async () => {
  const first = await get('/cats').expect(200);

  expect(first.headers.get('ratelimit-policy')).toBe('3;w=1, 20;w=60');
  expect(first.headers.get('ratelimit-remaining')).toBe('2');
  await get('/cats').expect(200);
  await get('/cats').expect(200);

  const limited = await get('/cats').expect(429);

  expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
  expect(limited.body).toMatchObject({ statusCode: 429, message: 'Too Many Requests' });
});

test('each issued API key is counted on its own', async () => {
  for (let i = 0; i < 3; i++) await get('/cats', 'key-a').expect(200);

  await get('/cats', 'key-a').expect(429);
  await get('/cats', 'key-b').expect(200);
  await get('/cats').expect(200);
});

test('an unknown key gets no bucket of its own: it counts by IP', async () => {
  await get('/cats', 'made-up-1').expect(200);
  await get('/cats', 'made-up-2').expect(200);
  await get('/cats', 'made-up-3').expect(200);
  await get('/cats', 'made-up-4').expect(429);
  await get('/cats').expect(429);
});

test('@Throttle() makes login stricter, counted by IP even with a key', async () => {
  const login = (key: string) =>
    request(app)
      .post('/auth/login')
      .set('x-api-key', key)
      .send({ email: 'ada@example.com', password: 'guess' });

  await login('key-a').expect(401);
  await login('key-b').expect(429);
});

test('@SkipThrottle() routes are never limited', async () => {
  for (let i = 0; i < 10; i++) await get('/health').expect(200, { status: 'ok' });
});

test('skipIf: the internal token skips every limit; a wrong one is limited', async () => {
  for (let i = 0; i < 10; i++) await get('/cats').set('x-internal-token', 'let-me-in').expect(200);

  for (let i = 0; i < 3; i++) await get('/cats').set('x-internal-token', 'let-me-ix').expect(200);

  await get('/cats').set('x-internal-token', 'let-me-ix').expect(429);
});
