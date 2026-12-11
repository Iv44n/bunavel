/**
 * Pacing on the native wire (TCP, NATS, RabbitMQ): a native client answers the first item at
 * once, so the server counts the wait for its first credit from the first item. A working
 * control channel keeps the stream paced; a broken one (here: credit the client's codec can't
 * encode) costs about a second, then the stream goes on unpaced, logged once per server.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { createClient, type ClientOptions, type TextCodec } from 'bunavel/microservices';
import {
  closeOpened,
  counts,
  NATS_URL,
  opened,
  P,
  RMQ_URL,
  start,
  tilde,
  transportOptions,
} from './fixtures/codec-fixtures';

afterEach(closeOpened);

/** `tilde`, but the client's control messages (credit) can't be encoded: none is sent. */
const muteControl: TextCodec = {
  ...tilde,
  encode: (value) => {
    const packet = value as Record<string, unknown>;

    if (!('pattern' in packet) && ('credit' in packet || 'isDisposed' in packet))
      throw new Error('no control');

    return tilde.encode(value);
  },
};

const transports = [
  { name: 'TCP', enabled: true },
  { name: 'NATS', enabled: Boolean(NATS_URL) },
  { name: 'RMQ', enabled: Boolean(RMQ_URL) },
] as const;

for (const { name, enabled } of transports)
  describe.skipIf(!enabled)(`native pacing over ${name}`, () => {
    async function pair(codec: TextCodec) {
      const app = await start(name, { wire: 'native', codec: tilde });
      const client = createClient({
        transport: name,
        options: transportOptions(name, app.port ?? 0),
        wire: 'native',
        codec,
        timeout: 10_000,
      } as ClientOptions);

      opened.push(client);

      return { app, client };
    }

    const drain = async (items: AsyncIterator<number>) => {
      const rest: number[] = [];

      for (let next = await items.next(); !next.done; next = await items.next())
        rest.push(next.value);

      return rest;
    };

    test('a working control channel keeps the stream at the credit', async () => {
      const { client } = await pair(tilde);

      counts.produced = 0;
      const items = client.send<number>(P('count'), 50, { credit: 2 })[Symbol.asyncIterator]();

      expect((await items.next()).value).toBe(0);
      await Bun.sleep(1300);
      // The credit (2) and the grant for the item read: still held back past the second.
      expect(counts.produced).toBeLessThanOrEqual(4);
      expect(await drain(items)).toEqual(Array.from({ length: 49 }, (_, i) => i + 1));
    });

    test('with no credit coming, the stream goes on unpaced after about a second', async () => {
      const { app, client } = await pair(muteControl);

      counts.produced = 0;
      const began = Date.now();
      const items = client.send<number>(P('count'), 50, { credit: 2 })[Symbol.asyncIterator]();

      expect((await items.next()).value).toBe(0);
      expect(await drain(items)).toEqual(Array.from({ length: 49 }, (_, i) => i + 1));
      const took = Date.now() - began;

      expect(took).toBeGreaterThanOrEqual(900);
      expect(took).toBeLessThan(3000);
      // A second such stream isn't logged again.
      await drain(client.send<number>(P('count'), 5, { credit: 2 })[Symbol.asyncIterator]());
      const warned = app.logs.warnings.filter((w) => w.includes('goes on unpaced'));

      expect(warned).toEqual([
        `${name}: a native client's stream got no credit within 1000ms of its first item and goes on unpaced; its control channel may be refused (logged once)`,
      ]);
    });
  });
