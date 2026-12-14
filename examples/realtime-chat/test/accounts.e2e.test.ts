import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Redis } from 'bunavel/redis';
import { connectWs, request, type TestingModule } from 'bunavel/testing';
import { RedisKeys } from '../src/redis/redis-keys';
import type { ConnectionsService } from '../src/chat/connections.service';
import { sha256 } from '../src/users/utils/tokens';
import { REDIS_URL, connect, signUp, startInstance, ticketFor, useTestRedis } from './support';

describe.skipIf(!REDIS_URL)('accounts and connection tickets (TEST_REDIS_URL)', () => {
  let app: TestingModule;
  let base: URL;
  let connections: ConnectionsService;
  let cleanup: () => Promise<void>;

  /** A raw WebSocket handshake, to read the HTTP answer of a refused upgrade. */
  function handshake(path: string, headers: Record<string, string> = {}) {
    return fetch(new URL(path, base), {
      headers: {
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        ...headers,
      },
    });
  }

  beforeAll(async () => {
    cleanup = useTestRedis('accounts');
    ({ app, base, connections } = await startInstance());
  });

  afterAll(async () => {
    await app?.close();
    await cleanup?.();
  });

  test('sign up, sign in, and refuse a taken email or a wrong password', async () => {
    const { user } = await signUp(app, 'ada');

    expect(user).toEqual({ id: expect.any(String), name: 'ada' });
    await request(app)
      .post('/auth/signup')
      .send({ email: 'ADA@example.com', name: 'x', password: '12345678' })
      .expect(409);
    await request(app)
      .post('/auth/signin')
      .send({ email: 'ada@example.com', password: 'wrong password' })
      .expect(401, { statusCode: 401, message: 'Wrong email or password' });

    const signedIn = await request(app)
      .post('/auth/signin')
      .send({ email: 'ada@example.com', password: 'correct horse battery' })
      .expect(200)
      .json<{ user: { id: string } }>();

    expect(signedIn.user.id).toBe(user.id);
  });

  test('a ticket needs a session token, and the upgrade a valid ticket', async () => {
    await request(app).post('/auth/ticket').expect(401);
    await request(app).post('/auth/ticket').set('authorization', 'Bearer made-up').expect(401);
    expect((await handshake('/chat')).status).toBe(401);
    expect((await handshake('/chat?ticket=made-up')).status).toBe(401);
  });

  test('of two handshakes racing with one ticket, exactly one connects', async () => {
    const { token } = await signUp(app, 'bob');
    const ticket = await ticketFor(app, token);
    const results = await Promise.all([
      handshake(`/chat?ticket=${ticket}`),
      handshake(`/chat?ticket=${ticket}`),
    ]);

    expect(results.map((res) => res.status).sort()).toEqual([101, 401]);
  });

  test('a ticket expires after 30 seconds', async () => {
    const { token } = await signUp(app, 'erin');
    const ticket = await ticketFor(app, token);
    const key = app.get(RedisKeys).ticket(sha256(ticket));

    expect(await app.get(Redis).ttl(key)).toBeWithin(1, 31);
    // Fast-forward: let the key expire now instead of in 30 seconds.
    await app.get(Redis).send('PEXPIRE', [key, '1']);
    await Bun.sleep(10);
    expect((await handshake(`/chat?ticket=${ticket}`)).status).toBe(401);
  });

  test('non-browser clients may connect with their session token instead', async () => {
    const { token } = await signUp(app, 'carol');
    const ws = await connectWs(new URL('/chat', base), {
      headers: { authorization: `Bearer ${token}` },
    });

    expect((await ws.next('welcome')).data).toMatchObject({ user: { name: 'carol' } });
    await ws.close();
  });

  test('a socket that only listens is closed once its session ends some other way', async () => {
    const { token } = await signUp(app, 'liz');
    const ws = await connect(app, base, token);

    // The session expires (no sign-out, so no broadcast); the next sweep notices.
    await app.get(Redis).del(app.get(RedisKeys).session(sha256(token)));
    await connections.sweep();
    expect(await ws.closed).toMatchObject({ code: 4401, reason: 'Signed out' });
  });

  test('signing out closes the open sockets and voids unused tickets', async () => {
    const { token } = await signUp(app, 'dave');
    const ws = await connect(app, base, token);
    const unused = await ticketFor(app, token);

    await request(app).post('/auth/signout').set('authorization', `Bearer ${token}`).expect(204);

    // The server closed the socket the session opened.
    expect(await ws.closed).toMatchObject({ code: 4401, reason: 'Signed out' });
    expect((await handshake(`/chat?ticket=${unused}`)).status).toBe(401);
    await request(app).post('/auth/ticket').set('authorization', `Bearer ${token}`).expect(401);
  });
});
