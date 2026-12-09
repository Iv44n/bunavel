/**
 * The `wire` and `codec` options: their default, the values each transport takes, and the
 * combinations refused when a server or client is built.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel } from 'bunavel';
import {
  createClient,
  jsonCodec,
  KafkaClientTransport,
  KafkaServerTransport,
  RedisClientTransport,
  RedisServerTransport,
  TcpClientTransport,
  TcpServerTransport,
  Transport,
  type ClientOptions,
  type ClientTransport,
  type Codec,
  type ServerTransport,
} from 'bunavel/microservices';
import {
  closeOpened,
  binaryCodec,
  client,
  codec,
  EchoModule,
  hooks,
  opened,
  server,
  StaticCodec,
} from './fixtures/wire-fixtures';

afterEach(closeOpened);

describe('the wire option', () => {
  // Until the native wire lands, 'native' sends what 'nest' sends: these check that each
  // value is accepted end to end, not what goes on the wire.
  for (const wire of [undefined, 'nest', 'native'] as const)
    test(`a server and a client with wire ${String(wire)} talk to each other`, async () => {
      const app = await server({ wire });
      await app.listen();
      const proxy = createClient({
        transport: Transport.TCP,
        options: { host: '127.0.0.1', port: app.port! },
        wire,
      });
      opened.push(proxy);
      expect(await proxy.send('echo', [1, 'a'])).toEqual({ echoed: [1, 'a'] });
    });

  test('the native wire takes a codec, a plain object or a class', async () => {
    for (const c of [codec, StaticCodec] satisfies Codec[]) {
      await server({ wire: 'native', codec: c });
      client({ wire: 'native', codec: c });
    }
    for (const transport of ['TCP', 'NATS', 'RMQ', 'MQTT'] as const)
      client({ transport, wire: 'native', codec: binaryCodec } as ClientOptions);
  });

  test('Redis refuses a binary codec, Kafka any codec but JSON', async () => {
    for (const transport of ['REDIS'] as const) {
      const message = `${transport}: the codec "test-bytes" is binary, and ${transport} carries text`;
      expect(() => client({ transport, wire: 'native', codec: binaryCodec } as never)).toThrow(
        message,
      );
      await expect(
        server({ transport, wire: 'native', codec: binaryCodec } as never),
      ).rejects.toThrow(message);
    }
    expect(() => client({ transport: 'KAFKA', wire: 'native', codec } as never)).toThrow(
      "KAFKA: codecs other than JSON aren't supported on KAFKA yet",
    );
    client({ transport: Transport.KAFKA, wire: 'native', codec: jsonCodec });
  });

  test('a transport built by hand refuses a codec it cannot carry', () => {
    const logger = { error() {}, warn() {} };
    const binary = { wire: 'native', codec: binaryCodec } as never;
    const text = 'is binary, and';
    // TCP's native framing carries bytes.
    expect(() => new TcpClientTransport({}, binary)).not.toThrow();
    expect(() => new TcpServerTransport({}, logger, binary)).not.toThrow();
    expect(() => new RedisClientTransport({}, undefined, binary)).toThrow(
      `REDIS: the codec "test-bytes" ${text}`,
    );
    expect(() => new RedisServerTransport({}, logger, undefined, binary)).toThrow(
      `REDIS: the codec`,
    );
    const kafka = "KAFKA: codecs other than JSON aren't supported on KAFKA yet";
    expect(() => new KafkaClientTransport({}, { wire: 'native', codec })).toThrow(kafka);
    expect(() => new KafkaServerTransport({}, logger, { wire: 'native', codec })).toThrow(kafka);
  });

  test('an unknown wire is refused when the server or client is built', async () => {
    for (const [wire, shown] of [
      ['nestjs', '"nestjs"'],
      [5, '5'],
      [false, 'false'],
      [{}, '(object)'],
      [['native'], '(object)'],
    ] as const) {
      const options = { wire } as unknown as Partial<ClientOptions>;
      expect(() => client(options)).toThrow(`TCP: unknown wire ${shown}; use 'native' or 'nest'`);
    }
    hooks.init = 0;
    await expect(server({ transport: Transport.REDIS, wire: 'x' } as never)).rejects.toThrow(
      `REDIS: unknown wire "x"`,
    );
    // Refused before the app was built.
    expect(hooks.init).toBe(0);
  });

  test('null counts as left out, for wire and codec', async () => {
    client({ wire: null, codec: null } as never);
    await server({ wire: null, codec: null } as never);
    expect(() =>
      createClient({ transport: Transport.IN_PROCESS, wire: null, codec: null } as never),
    ).not.toThrow();
  });

  test('a codec is refused with wire nest, given or by default', async () => {
    const message = "a codec needs wire: 'native'";
    expect(() => client({ wire: 'nest', codec })).toThrow(`TCP: ${message}`);
    expect(() => client({ codec })).toThrow(message);
    await expect(server({ codec })).rejects.toThrow(message);
    await expect(server({ transport: Transport.NATS, wire: 'nest', codec })).rejects.toThrow(
      `NATS: ${message}`,
    );
  });

  test('a codec needs a name, a content type, a binary flag, encode() and decode()', () => {
    const { binary: _, ...noBinary } = codec;
    for (const bad of [
      {},
      'json',
      noBinary,
      { ...codec, binary: 'no' },
      { ...codec, name: '' },
      { ...codec, decode: 1 },
    ])
      expect(() => client({ wire: 'native', codec: bad as never })).toThrow(
        'TCP: a codec needs a name, a contentType, a binary flag, and encode() and decode() methods',
      );
  });

  test('gRPC, in-process and custom transports refuse wire and codec', async () => {
    const grpc = { package: 'x', protoPath: 'x.proto' };
    expect(() =>
      // @ts-expect-error gRPC has no wire option.
      createClient({ transport: Transport.GRPC, options: grpc, wire: 'nest' }),
    ).toThrow('`wire` has no effect on GRPC');
    expect(() =>
      // @ts-expect-error in-process has no codec option.
      createClient({ transport: Transport.IN_PROCESS, codec }),
    ).toThrow('`codec` has no effect on IN_PROCESS');
    const customClass = () => ({}) as ClientTransport;
    // Not an object literal either: the type still refuses it.
    const custom = { customClass, wire: 'native' as const };
    // @ts-expect-error a custom transport has no wire option.
    expect(() => createClient(custom)).toThrow('`wire` has no effect on a custom transport');
    await expect(
      Bunavel.createMicroservice(EchoModule, {
        transport: Transport.GRPC,
        options: grpc,
        // @ts-expect-error gRPC has no wire option.
        wire: 'native',
      }),
    ).rejects.toThrow('`wire` has no effect on GRPC');
    const strategy = {} as ServerTransport;
    await expect(
      // @ts-expect-error a custom transport has no wire option.
      Bunavel.createMicroservice(EchoModule, { strategy, wire: 'nest' }),
    ).rejects.toThrow('`wire` has no effect on a custom transport');
  });

  test('every transport with a wire format of its own takes the option', () => {
    for (const transport of ['TCP', 'REDIS', 'NATS', 'RMQ', 'KAFKA', 'MQTT'] as const)
      for (const wire of ['native', 'nest'] as const) {
        const options = { transport, wire } as ClientOptions;
        expect(() => client(options)).not.toThrow();
      }
  });
});
