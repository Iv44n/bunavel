/**
 * Codecs at the edges: bytes a binary codec reuses, control messages a codec can't encode,
 * and RabbitMQ's handling of messages and replies a codec can't decode.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel } from 'bunavel';
import {
  createClient,
  type ClientOptions,
  type MicroserviceOptions,
  type TextCodec,
} from 'bunavel/microservices';
import { captureLogs, until } from './fixtures/microservices-helpers';
import {
  closeOpened,
  CodecModule,
  events,
  ns,
  opened,
  P,
  REDIS_URL,
  RMQ_URL,
  start,
  tilde,
  transportOptions,
  transports,
} from './fixtures/codec-fixtures';

afterEach(closeOpened);

for (const { name, codec, enabled } of transports)
  test.skipIf(!enabled)(
    `${name}: requests encoded before the client connects keep their own bytes`,
    async () => {
      const app = await start(name, { wire: 'native', codec });
      const client = createClient({
        transport: name,
        options: transportOptions(name, app.port ?? 0),
        wire: 'native',
        codec,
        timeout: 3000,
      } as ClientOptions);
      opened.push(client);
      // Both encoded at once, while the client connects: a codec that reuses its buffer
      // (`tagged`) would leave the first one holding the second's bytes, were they not copied.
      const [first, second] = await Promise.all([
        client.send(P('echo'), 1),
        client.send(P('echo'), 'a longer second request'),
      ]);
      expect([first, second]).toEqual([{ echoed: 1 }, { echoed: 'a longer second request' }]);
    },
  );

/** `tilde`, but a client control message (no pattern, no reply) can't be encoded. */
const muteControl: TextCodec = {
  ...tilde,
  name: 'mute-control',
  encode: (value) => {
    const packet = value as Record<string, unknown>;
    if (!('pattern' in packet) && ('credit' in packet || 'isDisposed' in packet))
      throw new Error('no control');
    return tilde.encode(value);
  },
};

// Redis (pub/sub) falls back to an unpaced stream; on TCP's native wire, which always paces,
// the same guard is covered by the native pacing suite.
for (const name of ['REDIS'] as const)
  test.skipIf(!REDIS_URL)(
    `${name}: a control message the codec can't encode leaves the stream going`,
    async () => {
      const app = await start(name, { wire: 'native', codec: tilde });
      const client = createClient({
        transport: name,
        options: transportOptions(name, app.port ?? 0),
        wire: 'native',
        codec: muteControl,
        timeout: 5000,
      } as ClientOptions);
      opened.push(client);
      const items: number[] = [];
      for await (const n of client.send<number>(P('count'), 10, { credit: 2 })) items.push(n);
      expect(items).toEqual(Array.from({ length: 10 }, (_, i) => i));
    },
    10_000,
  );

describe.skipIf(!RMQ_URL)('a codec over RabbitMQ', () => {
  test("a client fails a request at once on a reply it can't decode", async () => {
    // The server answers JSON; the client's codec reads nothing.
    // The server answers marked JSON; the client's codec claims JSON but reads nothing.
    await start('RMQ', { wire: 'native' });
    const deaf: TextCodec = {
      name: 'deaf',
      contentType: 'application/json',
      binary: false,
      encode: (value) => JSON.stringify(value),
      decode: () => {
        throw new Error('deaf');
      },
    };
    const client = createClient({
      transport: 'RMQ',
      options: transportOptions('RMQ', 0),
      wire: 'native',
      codec: deaf,
      timeout: 5000,
    });
    opened.push(client);
    const began = Date.now();
    const error = await Promise.resolve(client.send(P('echo'), 1)).catch((e: unknown) => e);
    expect((error as Error).message).toBe('RMQ: received a reply that is not "deaf"');
    expect(Date.now() - began).toBeLessThan(2000);
  });

  test("a server nacks a message it can't decode: it isn't delivered again", async () => {
    const queue = `${ns}-nack`;
    // Not auto-deleted between the two servers; gone 10 s after the last one leaves.
    const options = {
      urls: [RMQ_URL],
      queue,
      noAck: false,
      queueOptions: { durable: true, arguments: { 'x-expires': 10_000 } },
    };
    const serve = async (wire: Partial<MicroserviceOptions>) => {
      const app = await Bunavel.createMicroservice(CodecModule, {
        transport: 'RMQ',
        options,
        ...wire,
      } as MicroserviceOptions);
      const logs = captureLogs();
      app.logger = logs.logger;
      opened.push(app);
      await app.listen();
      return { app, logs };
    };
    const first = await serve({ wire: 'native', codec: tilde });
    // Marked as `tilde`, but not tilde: the server can't decode it.
    const broken: TextCodec = {
      ...tilde,
      name: 'broken',
      encode: (value) => JSON.stringify(value),
    };
    const client = createClient({
      transport: 'RMQ',
      options,
      wire: 'native',
      codec: broken,
    } as ClientOptions);
    opened.push(client);
    events.length = 0;
    await client.emit(P('seen'), 'once');
    await until(() => first.logs.warnings.some((w) => w.includes('not "tilde"')), 5000);
    // Closed: an unsettled message would go back to the queue, for the next server.
    await first.app.close();
    await serve({});
    await Bun.sleep(500);
    expect(events).toEqual([]);
  });
});
