import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { WsTestError, request, type TestingModule } from 'bunavel/testing';
import type { PresenceService } from '../src/chat/presence.service';
import { REDIS_URL, connectAs, startInstance, useTestRedis } from './support';

type Message = { id: string; text: string };

/** The `exception` payload a refused message was answered with. */
const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => (error as WsTestError).payload,
  );

describe.skipIf(!REDIS_URL)('chat gateway on Redis (TEST_REDIS_URL)', () => {
  let app: TestingModule;
  let base: URL;
  let presence: PresenceService;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    cleanup = useTestRedis('chat');
    ({ app, base, presence } = await startInstance());
  });

  afterAll(async () => {
    await app?.close();
    await cleanup?.();
  });

  test('joining answers with who is online and tells the others; leaving tells them too', async () => {
    const alice = await connectAs(app, base, 'alice');
    const bob = await connectAs(app, base, 'bob');

    expect(await alice.ws.request('join', { room: 'lobby' })).toEqual({
      room: 'lobby',
      online: [alice.user],
      messages: [],
    });

    const joined = (await bob.ws.request('join', { room: 'lobby' })) as { online: unknown[] };

    expect(joined.online).toHaveLength(2);
    expect((await alice.ws.next('presence')).data).toEqual({
      room: 'lobby',
      user: bob.user,
      online: true,
    });

    expect(await bob.ws.request('leave', { room: 'lobby' })).toEqual({ room: 'lobby' });
    expect((await alice.ws.next('presence')).data).toEqual({
      room: 'lobby',
      user: bob.user,
      online: false,
    });
    // Out of the room: bob can no longer speak in it.
    expect(await refusal(bob.ws.request('say', { room: 'lobby', text: 'hi' }))).toMatchObject({
      message: 'Forbidden resource',
    });

    await bob.ws.close();
    await alice.ws.close();
  });

  test('a message is stored, sent to the others, and answered to the sender', async () => {
    const alice = await connectAs(app, base, 'alice2');
    const bob = await connectAs(app, base, 'bob2');

    await alice.ws.request('join', { room: 'general' });
    await bob.ws.request('join', { room: 'general' });

    const reply = await alice.ws.request('say', { room: 'general', text: '  hello  ' });

    expect(reply).toEqual({
      id: expect.stringMatching(/^\d+-\d+$/),
      room: 'general',
      from: alice.user,
      text: 'hello',
      at: expect.any(String),
    });
    expect((await bob.ws.next('message')).data).toEqual(reply);
    expect(alice.ws.messages.some((m) => m.event === 'message')).toBe(false);

    // A late joiner gets the history in its join reply, and over HTTP too.
    const carol = await connectAs(app, base, 'carol2');
    const joined = (await carol.ws.request('join', { room: 'general' })) as { messages: unknown[] };

    expect(joined.messages).toEqual([reply]);

    const state = await request(app)
      .get('/rooms/general')
      .set('authorization', `Bearer ${carol.token}`)
      .expect(200)
      .json<{ online: unknown[]; messages: unknown[] }>();

    expect(state.online).toHaveLength(3);
    expect(state.messages).toEqual([reply]);
    await request(app).get('/rooms/general').expect(401);

    await Promise.all([alice.ws.close(), bob.ws.close(), carol.ws.close()]);
  });

  test('history pages back through older messages', async () => {
    const alice = await connectAs(app, base, 'alice3');

    await alice.ws.request('join', { room: 'archive' });

    for (let i = 1; i <= 5; i++) await alice.ws.request('say', { room: 'archive', text: `m${i}` });

    const latest = (await alice.ws.request('history', { room: 'archive', limit: 2 })) as Message[];

    expect(latest.map((m) => m.text)).toEqual(['m4', 'm5']);

    const older = (await alice.ws.request('history', {
      room: 'archive',
      limit: 2,
      before: latest[0]!.id,
    })) as Message[];

    expect(older.map((m) => m.text)).toEqual(['m2', 'm3']);
    await alice.ws.close();
  });

  test('typing indicators reach the others in the room', async () => {
    const alice = await connectAs(app, base, 'alice4');
    const bob = await connectAs(app, base, 'bob4');

    await alice.ws.request('join', { room: 'typing' });
    await bob.ws.request('join', { room: 'typing' });
    alice.ws.send('typing', { room: 'typing', typing: true });

    expect((await bob.ws.next('typing')).data).toEqual({
      room: 'typing',
      user: alice.user,
      typing: true,
    });
    await Promise.all([alice.ws.close(), bob.ws.close()]);
  });

  test('outside a room, say, typing and history are refused; data is validated', async () => {
    const eve = await connectAs(app, base, 'eve');

    for (const [event, data] of [
      ['say', { room: 'secret', text: 'hi' }],
      ['typing', { room: 'secret', typing: true }],
      ['history', { room: 'secret' }],
    ] as const) {
      expect(await refusal(eve.ws.request(event, data))).toMatchObject({
        message: 'Forbidden resource',
      });
    }

    expect(await refusal(eve.ws.request('join', { room: 'Bad Room' }))).toMatchObject({
      message: 'Validation failed',
      issues: [{ path: 'room', message: 'Use lowercase letters, digits and dashes' }],
    });
    await eve.ws.close();
  });

  test('a connection can be in at most 20 rooms at once', async () => {
    const gina = await connectAs(app, base, 'gina');

    for (let i = 0; i < 20; i++) await gina.ws.request('join', { room: `room-${i}` });

    expect(await refusal(gina.ws.request('join', { room: 'room-20' }))).toMatchObject({
      message: 'Too many rooms',
      code: 'TOO_MANY_ROOMS',
    });
    // Rejoining a room it's already in isn't a new room.
    expect(await gina.ws.request('join', { room: 'room-0' })).toMatchObject({ room: 'room-0' });
    await gina.ws.close();
  });

  test('presence entries expire unless refreshed', async () => {
    const frank = await connectAs(app, base, 'frank');

    await frank.ws.request('join', { room: 'expiry' });
    expect(await presence.online('expiry')).toEqual([frank.user]);

    // Pretend a minute passed without a refresh, as if frank's instance had crashed.
    const realNow = Date.now;

    Date.now = () => realNow() + 61_000;

    try {
      expect(await presence.online('expiry')).toEqual([]);
      await presence.refresh();
      expect(await presence.online('expiry')).toEqual([frank.user]);
    } finally {
      Date.now = realNow;
    }

    await frank.ws.close();
  });
});
