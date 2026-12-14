import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { TestingModule } from 'bunavel/testing';
import type { PresenceService } from '../src/chat/presence.service';
import { REDIS_URL, connect, connectAs, startInstance, useTestRedis } from './support';

type Instance = { app: TestingModule; base: URL; presence: PresenceService };

// Instances of the app on one Redis, as behind a load balancer.
describe.skipIf(!REDIS_URL)('several instances (TEST_REDIS_URL)', () => {
  let a: Instance;
  let b: Instance;
  let cleanup: () => Promise<void>;

  beforeAll(async () => {
    cleanup = useTestRedis('instances');
    a = await startInstance();
    b = await startInstance();
  });

  afterAll(async () => {
    await a?.app.close();
    await b?.app.close();
    await cleanup?.();
  });

  test('users on different instances share rooms, history and presence', async () => {
    const alice = await connectAs(a.app, a.base, 'alice');
    const bob = await connectAs(b.app, b.base, 'bob');

    await alice.ws.request('join', { room: 'lobby' });

    const joined = (await bob.ws.request('join', { room: 'lobby' })) as { online: unknown[] };

    // Presence lives in Redis, so bob's instance sees alice.
    expect(joined.online).toContainEqual(alice.user);
    // The presence broadcast crossed over through the Redis adapter.
    expect((await alice.ws.next('presence')).data).toEqual({
      room: 'lobby',
      user: bob.user,
      online: true,
    });

    const sent = await bob.ws.request('say', { room: 'lobby', text: 'hi from b' });

    expect((await alice.ws.next('message')).data).toEqual(sent);
  });

  test('a user connected twice goes offline only when the last connection leaves', async () => {
    const carol = await connectAs(a.app, a.base, 'carol');
    const watcher = await connectAs(a.app, a.base, 'watcher');
    const second = await connect(b.app, b.base, carol.token);

    await watcher.ws.request('join', { room: 'twice' });
    await carol.ws.request('join', { room: 'twice' });
    expect((await watcher.ws.next('presence')).data).toMatchObject({ online: true });

    // Her second connection, on the other instance: already online, so no new announcement.
    const joined = (await second.request('join', { room: 'twice' })) as { online: unknown[] };

    expect(joined.online).toEqual([watcher.user, carol.user]);

    await carol.ws.close();
    // Still online through the other instance: no offline announcement yet.
    expect((await a.presence.online('twice')).map((user) => user.name).sort()).toEqual([
      'carol',
      'watcher',
    ]);

    await second.close();
    expect((await watcher.ws.next('presence')).data).toEqual({
      room: 'twice',
      user: carol.user,
      online: false,
    });
    // Exactly one online and one offline announcement for carol.
    expect(watcher.ws.messages.filter((m) => m.event === 'presence')).toHaveLength(2);
  });

  test('an instance that shuts down takes its users out of presence', async () => {
    // alice's connection on a is still open; stopping a closes it, as a deploy would.
    expect((await b.presence.online('lobby')).map((user) => user.name).sort()).toEqual([
      'alice',
      'bob',
    ]);
    await a.app.close();
    expect((await b.presence.online('lobby')).map((user) => user.name)).toEqual(['bob']);
  });
});
