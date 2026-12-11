/**
 * The native wire's marker on NATS and RabbitMQ: with JSON a `bv` key in the envelope, with
 * another codec the `bv-wire` header and the codec's content type on what a native side sends; a native server answering clients of either wire, each in
 * its own format; and a message of another version or codec refused with an error, not misread.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { connect as natsConnect, headers as natsHeaders } from '@nats-io/transport-node';
import {
  createClient,
  jsonCodec,
  type ClientOptions,
  type MicroserviceOptions,
  type TextCodec,
} from 'bunavel/microservices';
import {
  closeOpened,
  counts,
  events,
  NATS_URL,
  opened,
  P,
  RMQ_URL,
  start,
  tilde,
  transportOptions,
} from './fixtures/codec-fixtures';
import { until } from './fixtures/microservices-helpers';

afterEach(closeOpened);

/** Like `tilde`, with a `^`: another codec, another content type. */
const caret: TextCodec = {
  name: 'caret',
  contentType: 'application/x-caret',
  binary: false,
  encode: (value) => `^${JSON.stringify(value)}`,
  decode: (data) => {
    if (!data.startsWith('^')) throw new Error('not caret');

    return JSON.parse(data.slice(1));
  },
};

const brokers = [
  { name: 'NATS', enabled: Boolean(NATS_URL) },
  { name: 'RMQ', enabled: Boolean(RMQ_URL) },
] as const;

for (const { name, enabled } of brokers)
  describe.skipIf(!enabled)(`the native wire's marker over ${name}`, () => {
    async function pair(server: Partial<MicroserviceOptions>, client: Partial<ClientOptions>) {
      await start(name, server);
      const proxy = createClient({
        transport: name,
        options: transportOptions(name, 0),
        timeout: 3000,
        ...client,
      } as ClientOptions);

      opened.push(proxy);

      return proxy;
    }

    test('a native client with a codec of its own marks what it sends in headers', async () => {
      const client = await pair({ wire: 'native', codec: tilde }, { wire: 'native', codec: tilde });

      expect(await client.send(P('marker'), 1)).toEqual({ wire: '1', type: tilde.contentType });
    });

    test('a native client with JSON marks the envelope, not headers', async () => {
      const client = await pair({ wire: 'native' }, { wire: 'native' });

      expect(await client.send(P('marker'), 1)).toEqual({ wire: null, type: null });
      // Taken off before the handler: the packet is as a client on the nest wire sends it.
      expect(await client.send(P('echo'), { a: 1 })).toEqual({ echoed: { a: 1 } });
    });

    test('a client on the nest wire does not', async () => {
      const client = await pair({ wire: 'native' }, { wire: 'nest' });

      expect(await client.send(P('marker'), 1)).toEqual({ wire: null, type: null });
    });

    test('a native server with a codec answers a client on the nest wire in JSON', async () => {
      const client = await pair({ wire: 'native', codec: tilde }, { wire: 'nest' });

      expect(await client.send(P('echo'), { a: 1 })).toEqual({ echoed: { a: 1 } });
      events.length = 0;
      await client.emit(P('seen'), 'from nest');
      await until(() => events.length === 1, 5000);
      expect(events).toEqual(['from nest']);
      // Its control messages too (unmarked JSON): the stream is paced.
      counts.produced = 0;
      const items = client.send<number>(P('count'), 30, { credit: 2 })[Symbol.asyncIterator]();

      expect((await items.next()).value).toBe(0);
      await Bun.sleep(1300);
      expect(counts.produced).toBeLessThanOrEqual(4);
      let n = 1;

      for (let next = await items.next(); !next.done; next = await items.next())
        expect(next.value).toBe(n++);

      expect(n).toBe(30);
    });

    test('a native client with the JSON codec talks to a server on the nest wire', async () => {
      const client = await pair({ wire: 'nest' }, { wire: 'native', codec: jsonCodec });

      expect(await client.send(P('echo'), 'x')).toEqual({ echoed: 'x' });
      const items: number[] = [];

      for await (const i of client.send<number>(P('count'), 5, { credit: 2 })) items.push(i);

      expect(items).toEqual([0, 1, 2, 3, 4]);
    });

    test('another codec is an error at once, not a timeout', async () => {
      const client = await pair({ wire: 'native', codec: caret }, { wire: 'native', codec: tilde });
      const began = Date.now();

      await expect(Promise.resolve(client.send(P('echo'), 1))).rejects.toThrow(
        `${name}: a message encoded as "application/x-tilde"; this side's codec "caret" reads "application/x-caret"`,
      );
      expect(Date.now() - began).toBeLessThan(1500);
    });
  });

describe.skipIf(!NATS_URL)('the native wire version over NATS', () => {
  test('a message of another version is refused with an error', async () => {
    const app = await start('NATS', { wire: 'native' });
    const nc = await natsConnect({ servers: NATS_URL });

    try {
      const headers = natsHeaders();

      headers.set('bv-wire', '2');
      const body = JSON.stringify({ pattern: P('echo'), data: 1, id: '1' });
      const reply = await nc.request(P('echo'), body, { headers, timeout: 2000 });

      expect(reply.json()).toEqual({
        err: 'NATS: a message of native wire version 2; this side speaks version 1',
        status: 'error',
        isDisposed: true,
      });
      expect(app.logs.warnings.some((w) => w.includes('version 2'))).toBe(true);
    } finally {
      await nc.close();
    }
  });
});
