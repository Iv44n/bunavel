import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { WsTestError, request, type TestingModule } from 'bunavel/testing';
import { REDIS_URL, connectAs, startInstance, useTestRedis } from './support';

describe.skipIf(!REDIS_URL)('rate limits (TEST_REDIS_URL)', () => {
  let app: TestingModule;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    cleanup = useTestRedis('limits', { AUTH_RATE_LIMIT: '3' });
    ({ app } = await startInstance());
  });

  afterAll(async () => {
    await app?.close();
    await cleanup?.();
  });

  test('sign-in attempts past the limit get a 429 with Retry-After', async () => {
    const attempt = () =>
      request(app).post('/auth/signin').send({ email: 'x@example.com', password: 'guess' });

    for (let i = 0; i < 3; i++) await attempt().expect(401);

    const res = await attempt().expect(429);

    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    // Sign-up has its own budget: the limit counts per route.
    await request(app)
      .post('/auth/signup')
      .send({ email: 'new@example.com', name: 'new', password: 'correct horse battery' })
      .expect(201);
  });
});

describe.skipIf(!REDIS_URL)('message limits (TEST_REDIS_URL)', () => {
  let app: TestingModule;
  let base: URL;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    cleanup = useTestRedis('message_limits');
    ({ app, base } = await startInstance());
  });

  afterAll(async () => {
    await app?.close();
    await cleanup?.();
  });

  test('say is limited to 20 messages per 10 seconds per user', async () => {
    const ada = await connectAs(app, base, 'ada');

    await ada.ws.request('join', { room: 'fast' });

    for (let i = 0; i < 20; i++) await ada.ws.request('say', { room: 'fast', text: `m${i}` });

    const refused = await ada.ws
      .request('say', { room: 'fast', text: 'one too many' })
      .catch((error: unknown) => error);

    expect((refused as WsTestError).payload).toMatchObject({ message: 'Too Many Requests' });

    // Other events have their own budget, and other users theirs.
    expect(await ada.ws.request('history', { room: 'fast', limit: 1 })).toHaveLength(1);

    const bob = await connectAs(app, base, 'bob');

    await bob.ws.request('join', { room: 'fast' });
    expect(await bob.ws.request('say', { room: 'fast', text: 'hi' })).toMatchObject({ text: 'hi' });
    await Promise.all([ada.ws.close(), bob.ws.close()]);
  });
});
