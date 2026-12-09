/**
 * Codecs on the native wire: what a server and a client encode with, end to end (requests,
 * streamed replies paced through control messages, events) over TCP and, when their URLs are
 * set, Redis, NATS, RabbitMQ and MQTT. The JSON codec sends the bytes the 'nest' wire sends.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  createClient,
  FrameDecoder,
  encodeFrame,
  TcpClientTransport,
  type ClientOptions,
  type MicroserviceOptions,
  type TextCodec,
} from 'bunavel/microservices';
import { until } from './fixtures/microservices-helpers';
import {
  closeOpened,
  counts,
  events,
  opened,
  P,
  start,
  tilde,
  transportOptions,
  transports,
} from './fixtures/codec-fixtures';

afterEach(closeOpened);

for (const { name, codec, enabled } of transports)
  describe.skipIf(!enabled)(`codec "${codec.name}" over ${name}`, () => {
    /** A server and a client, both native with `codec` unless `client` says otherwise. */
    async function pair(client: Partial<ClientOptions> = { wire: 'native', codec }) {
      const app = await start(name, { wire: 'native', codec });
      const proxy = createClient({
        transport: name,
        options: transportOptions(name, app.port ?? 0),
        timeout: 2000,
        ...client,
      } as ClientOptions);
      opened.push(proxy);
      return Object.assign(proxy, { app });
    }

    test('requests, paced streams and events go through it', async () => {
      const client = await pair();
      expect(await client.send(P('echo'), { é: [1, 'two'] })).toEqual({
        echoed: { é: [1, 'two'] },
      });
      // A credit of 2 makes the client send control messages, encoded with the codec too.
      const items: number[] = [];
      for await (const n of client.send<number>(P('count'), 20, { credit: 2 })) items.push(n);
      expect(items).toEqual(Array.from({ length: 20 }, (_, i) => i));
      events.length = 0;
      await client.emit(P('seen'), { at: name });
      await until(() => events.length === 1, 5000);
      expect(events).toEqual([{ at: name }]);
    });

    // MQTT streams aren't paced.
    test.skipIf(name === 'MQTT')(
      'control messages go through it: the stream is paced',
      async () => {
        const client = await pair();
        counts.produced = 0;
        const items = client.send<number>(P('count'), 50, { credit: 2 })[Symbol.asyncIterator]();
        expect((await items.next()).value).toBe(0);
        // Past the 1 s a server waits for its client's first control message before it would
        // go on unpaced: still held back by the credit granted.
        await Bun.sleep(1300);
        expect(counts.produced).toBeLessThanOrEqual(4);
        const rest: number[] = [];
        for (let next = await items.next(); !next.done; next = await items.next())
          rest.push(next.value);
        expect(rest).toEqual(Array.from({ length: 49 }, (_, i) => i + 1));
      },
    );

    // TCP, NATS and RabbitMQ tell the wires apart and answer it in JSON (see the marker and
    // TCP framing suites).
    test.skipIf(name === 'TCP' || name === 'NATS' || name === 'RMQ')(
      'a client without the codec gets no answer, and runs no handler',
      async () => {
        const client = await pair({ timeout: 500 });
        await expect(Promise.resolve(client.send(P('echo'), 1))).rejects.toThrow();
        events.length = 0;
        await client.emit(P('seen'), 'plain').catch(() => {});
        await Bun.sleep(300);
        expect(events).toEqual([]);
      },
    );
  });

describe('a custom codec over TCP', () => {
  test("a frame it can't decode is a FrameError naming it", () => {
    const decoder = new FrameDecoder(1024, tilde);
    const frame = new TextEncoder().encode(encodeFrame({ pattern: 'x', data: 1 }));
    expect(() => decoder.push(frame, () => {})).toThrow('Invalid tilde in frame');
  });

  test("a reply it can't encode is answered with an internal error, also encoded", async () => {
    const poisonous: TextCodec = {
      ...tilde,
      name: 'poisonous',
      encode: (value) => {
        const text = tilde.encode(value);
        if (text.includes('"poison"')) throw new Error('no poison');
        return text;
      },
    };
    const app = await start('TCP', { wire: 'native', codec: poisonous });
    const client = createClient({
      transport: 'TCP',
      options: { host: '127.0.0.1', port: app.port! },
      wire: 'native',
      codec: poisonous,
    });
    opened.push(client);
    const error = await Promise.resolve(client.send(P('poison'), 1)).catch((e: unknown) => e);
    expect((error as Error).message).toBe('Internal server error');
    expect(await client.send(P('echo'), 2)).toEqual({ echoed: 2 });
  });
});

describe('the JSON codec over TCP', () => {
  /** The raw text of the reply a server sends to one request. */
  async function rawReply(wire: Partial<MicroserviceOptions>): Promise<string> {
    const app = await start('TCP', wire);
    let raw = '';
    let done!: () => void;
    const replied = new Promise<void>((resolve) => (done = resolve));
    const decoder = new FrameDecoder(1 << 20);
    const socket = await Bun.connect({
      hostname: '127.0.0.1',
      port: app.port!,
      socket: {
        data: (_, chunk) => {
          raw += new TextDecoder().decode(chunk);
          decoder.push(chunk, () => done());
        },
      },
    });
    socket.write(encodeFrame({ pattern: P('echo'), data: { é: '😀', n: 1.5 }, id: '7' }));
    await replied;
    socket.end();
    return raw;
  }

  test("sends what the 'nest' wire sends", async () => {
    const nest = await rawReply({ wire: 'nest' });
    expect(await rawReply({ wire: 'native' })).toBe(nest);
    expect(nest).toContain('"echoed"');
  });
});

describe('a built-in transport given as a custom one', () => {
  test('takes its wire and codec as constructor arguments', async () => {
    const app = await start('TCP', { wire: 'native', codec: tilde });
    const transport = new TcpClientTransport(
      { host: '127.0.0.1', port: app.port! },
      { wire: 'native', codec: tilde },
    );
    expect(transport.wire).toEqual({ wire: 'native', codec: tilde });
    const client = createClient({ customClass: () => transport });
    opened.push(client);
    expect(await client.send(P('echo'), 'x')).toEqual({ echoed: 'x' });
  });
});
