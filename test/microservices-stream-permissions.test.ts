// A broker that refuses a paced stream's control channel (the server may not subscribe to
// it, or the client may not publish to it): the stream goes on unpaced, never stuck.
// NATS needs a server at TEST_NATS_PERM_URL with users `srv` (may subscribe to `svc.>`
// only), `cli` (may publish to `svc.>` only) and `open`, all with password `x`. Redis users
// are made with ACL SETUSER on TEST_REDIS_URL (skipped where that isn't allowed).
import { afterEach, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { Bunavel, Controller, Module } from 'bunavel';
import { createClient, MessagePattern, Transport } from 'bunavel/microservices';
import { closeEdge, track, waitFor } from './fixtures/microservices-edge';
import { captureLogs } from './fixtures/microservices-helpers';

afterEach(closeEdge);

const NATS_PERM_URL = process.env.TEST_NATS_PERM_URL;
const REDIS_URL = process.env.TEST_REDIS_URL;

const svc = `svc.${crypto.randomUUID().slice(0, 8)}`;

@Controller()
class Svc {
  @MessagePattern(svc)
  async *stream(n: number) {
    for (let i = 0; i < n; i++) yield i;
  }
}
@Module({ controllers: [Svc] })
class SvcModule {}

/** Items a client iterating a 3000-item stream (64 credit) gets from a server. */
async function iterateAll(
  server: Parameters<typeof Bunavel.createMicroservice>[1],
  client: Parameters<typeof createClient>[0],
): Promise<number> {
  const app = track(await Bunavel.createMicroservice(SvcModule, server));

  app.logger = captureLogs().logger;
  await app.listen();
  const c = track(createClient(client));
  let n = 0;

  for await (const _ of c.send(svc, 3000, { credit: 64 })) n++;

  // The next case's server would share the channel.
  await c.close();
  await app.close();

  return n;
}

describe.skipIf(!NATS_PERM_URL)('NATS with permissions on the control subject', () => {
  for (const [srv, cli] of [
    ['srv', 'open'],
    ['open', 'cli'],
    ['srv', 'cli'],
  ] as const)
    test(`server ${srv}, client ${cli}: the whole stream arrives`, async () => {
      const n = await iterateAll(
        { transport: Transport.NATS, options: { servers: NATS_PERM_URL, user: srv, pass: 'x' } },
        {
          transport: Transport.NATS,
          options: { servers: NATS_PERM_URL, user: cli, pass: 'x' },
          timeout: 2000,
        },
      );

      expect(n).toBe(3000);
    });

  test('a server that may not subscribe to its control subject paces nothing', async () => {
    const app = track(
      await Bunavel.createMicroservice(SvcModule, {
        transport: Transport.NATS,
        options: { servers: NATS_PERM_URL, user: 'srv', pass: 'x' },
      }),
    );

    app.logger = captureLogs().logger;
    await app.listen();
    const peer = (app.transport as unknown as { peer: { controlAddress: string } }).peer;

    // Refused by the NATS server after listen(): the address is cleared, so no `flow` names it.
    await waitFor(() => peer.controlAddress === '', 3000, 'the refused subscription');
  });
});

describe.skipIf(!REDIS_URL)('Redis with an ACL on the control channel', () => {
  const user = `bunavel-acl-${crypto.randomUUID().slice(0, 8)}`;

  const url = (name: string) => {
    const u = new URL(REDIS_URL!);

    u.username = name;
    u.password = 'x';

    return u.toString();
  };

  test('a server and a client that may not use it still get the whole stream', async () => {
    const admin = new RedisClient(REDIS_URL!);

    track({
      close: async () => {
        await admin.send('ACL', ['DELUSER', `${user}-srv`, `${user}-cli`]).catch(() => {});
        admin.close();
      },
    });
    const allowed = ['on', '>x', '~*', '&svc.*', '+@all'];
    const made = await admin
      .send('ACL', ['SETUSER', `${user}-srv`, ...allowed])
      .then(() => admin.send('ACL', ['SETUSER', `${user}-cli`, ...allowed]))
      .then(
        () => true,
        () => false,
      );

    // A Redis without ACLs, or without the right to change them.
    if (!made) return;

    expect(
      await iterateAll(
        { transport: Transport.REDIS, options: { url: url(`${user}-srv`) } },
        { transport: Transport.REDIS, options: { url: REDIS_URL }, timeout: 2000 },
      ),
    ).toBe(3000);
    expect(
      await iterateAll(
        { transport: Transport.REDIS, options: { url: REDIS_URL } },
        { transport: Transport.REDIS, options: { url: url(`${user}-cli`) }, timeout: 2000 },
      ),
    ).toBe(3000);
  });
});
