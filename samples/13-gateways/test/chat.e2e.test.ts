import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Test, TestingModule, WsTestError, connectWs, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

let app: TestingModule;
let base: URL;

const as = (token: string) =>
  connectWs(new URL('/chat', base), { headers: { authorization: `Bearer ${token}` } });

beforeAll(async () => {
  app = await Test.createTestingModule(AppModule).compile();

  // 127.0.0.1 and a free port: the client below connects over a real socket.
  const server = await app.listen({ port: 0, hostname: '127.0.0.1' });

  base = server.url;
});

afterAll(() => app.close());

describe('rooms', () => {
  test('a message reaches the other members of the room, not the sender', async () => {
    const alice = await as('alice-token');
    const bob = await as('bob-token');

    await alice.next('welcome');
    await bob.next('welcome');

    expect(await alice.request('join', { room: 'lobby' })).toEqual({ room: 'lobby', members: 1 });
    expect(await bob.request('join', { room: 'lobby' })).toEqual({ room: 'lobby', members: 2 });
    expect((await alice.next('joined')).data).toEqual({ room: 'lobby', user: 'bob' });

    const reply = await bob.request('say', { room: 'lobby', text: '  hello  ' });

    expect(reply).toMatchObject({ room: 'lobby', from: 'bob', text: 'hello' });
    expect((await alice.next('said')).data).toEqual(reply);
    expect(bob.messages.some((m) => m.event === 'said')).toBe(false);

    const history: unknown[] = [];

    for await (const message of alice.stream('history', { room: 'lobby' })) history.push(message);

    expect(history).toEqual([reply]);

    const stats = await request(app).get('/rooms/lobby').expect(200).json();

    expect(stats).toEqual({ room: 'lobby', members: 2, messages: 1 });

    await alice.close();
    await bob.close();
  });

  test('joining a room twice answers with the exception the handler threw', async () => {
    const alice = await as('alice-token');

    await alice.request('join', { room: 'twice' });

    const error = await alice.request('join', { room: 'twice' }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WsTestError);
    expect((error as WsTestError).payload).toEqual({
      status: 'error',
      message: 'Already in twice',
      code: 'ALREADY_JOINED',
    });
    await alice.close();
  });
});

describe('guards on messages', () => {
  test('a member who has not joined the room cannot speak in it', async () => {
    const bob = await as('bob-token');
    const error = await bob.request('say', { room: 'secret', text: 'hi' }).catch((e: unknown) => e);

    expect((error as WsTestError).payload).toMatchObject({ message: 'Forbidden resource' });
    // The connection stays open after a refused message.
    expect(await bob.request('join', { room: 'secret' })).toMatchObject({ room: 'secret' });
    await bob.close();
  });

  test('only admins may announce, and an announcement reaches the sender too', async () => {
    const bob = await as('bob-token');
    const admin = await as('admin-token');

    await bob.request('join', { room: 'news' });

    const refused = await bob
      .request('announce', { room: 'news', text: 'x' })
      .catch((e: unknown) => e);

    expect((refused as WsTestError).payload).toMatchObject({ message: 'Forbidden resource' });

    await admin.request('announce', { room: 'news', text: 'Maintenance at noon' });
    expect((await bob.next('announcement')).data).toEqual({
      room: 'news',
      text: 'Maintenance at noon',
    });
    await bob.close();
    await admin.close();
  });
});

describe('validation', () => {
  test('invalid data is answered with the issues and the handler does not run', async () => {
    const alice = await as('alice-token');
    const error = await alice.request('join', { room: 'Not Valid!' }).catch((e: unknown) => e);

    expect((error as WsTestError).payload).toEqual({
      status: 'error',
      message: 'Validation failed',
      issues: [{ in: 'body', path: 'room', message: 'Use lowercase letters, digits and dashes' }],
    });
    await alice.close();
  });
});
