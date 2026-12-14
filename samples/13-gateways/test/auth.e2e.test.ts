import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Test, type TestingModule, connectWs } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { UsersService } from '../src/auth/users.service';

let app: TestingModule;
let base: URL;

beforeAll(async () => {
  app = await Test.createTestingModule(AppModule).compile();
  base = (await app.listen({ port: 0, hostname: '127.0.0.1' })).url;
});

afterAll(() => app.close());

/** A raw WebSocket handshake, to read the HTTP answer of a refused upgrade. */
function handshake(headers: Record<string, string> = {}) {
  return fetch(new URL('/chat', base), {
    headers: {
      upgrade: 'websocket',
      connection: 'Upgrade',
      'sec-websocket-version': '13',
      'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      ...headers,
    },
  });
}

describe('the upgrade', () => {
  test('refuses a connection without a token with a 401', async () => {
    const res = await handshake();

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ statusCode: 401, message: 'A valid token is required' });
  });

  test('refuses a connection with an unknown token with a 401', async () => {
    expect((await handshake({ authorization: 'Bearer wrong-token' })).status).toBe(401);
  });

  test('accepts a token in the query string and greets the user', async () => {
    const ws = await connectWs(new URL('/chat?token=bob-token', base));

    expect((await ws.next('welcome')).data).toEqual({ user: 'bob' });
    await ws.close();
  });

  test('AuthGuard reads users from UsersService, which a test can replace', async () => {
    const fake = await Test.createTestingModule(AppModule)
      .overrideProvider(UsersService)
      .useValue({ findByToken: () => ({ id: 't', name: 'tester', role: 'admin' }) })
      .compile();

    try {
      const server = await fake.listen({ port: 0, hostname: '127.0.0.1' });
      const ws = await connectWs(new URL('/chat?token=anything', server.url));

      expect((await ws.next('welcome')).data).toEqual({ user: 'tester' });
      await ws.close();
    } finally {
      await fake.close();
    }
  });
});
