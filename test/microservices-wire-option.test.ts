/**
 * The `wire` and `codec` options: their default, the values each transport takes, and the
 * combinations refused when a server or client is built.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Injectable, Module } from 'bunavel';
import {
  ClientsModule,
  createClient,
  MessagePattern,
  Transport,
  type BinaryCodec,
  type ClientOptions,
  type ClientTransport,
  type Codec,
  type MicroserviceOptions,
  type ServerTransport,
  type TextCodec,
} from 'bunavel/microservices';
import { captureLogs } from './fixtures/microservices-helpers';

const opened: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  for (const item of opened.splice(0).reverse()) await item.close().catch(() => {});
});

const hooks = { init: 0, destroy: 0, shutdown: 0 };

@Injectable()
class Lifecycle {
  onModuleInit() {
    hooks.init++;
  }
  onModuleDestroy() {
    hooks.destroy++;
  }
  onApplicationShutdown() {
    hooks.shutdown++;
  }
}

@Controller()
class Echo {
  @MessagePattern('echo')
  echo(data: unknown) {
    return { echoed: data };
  }
}

@Module({ controllers: [Echo], providers: [Lifecycle] })
class EchoModule {}

const codec: TextCodec = {
  name: 'test',
  contentType: 'application/x-test',
  binary: false,
  encode: (value) => JSON.stringify(value),
  decode: (data) => JSON.parse(data),
};

const binaryCodec: BinaryCodec = {
  name: 'test-bytes',
  contentType: 'application/x-test-bytes',
  binary: true,
  encode: (value) => new TextEncoder().encode(JSON.stringify(value)),
  decode: (data) => JSON.parse(new TextDecoder().decode(data)),
};

/** A codec written as a class with static members. */
class StaticCodec {
  static readonly contentType = 'application/x-static';
  static readonly binary = false;
  static encode(value: unknown): string {
    return JSON.stringify(value);
  }
  static decode(data: string): unknown {
    return JSON.parse(data);
  }
}

/** A TCP server with these options on top, on a free port. */
async function server(options: Partial<MicroserviceOptions>) {
  const app = await Bunavel.createMicroservice(EchoModule, {
    transport: Transport.TCP,
    options: { host: '127.0.0.1', port: 0 },
    ...options,
  } as MicroserviceOptions);
  app.logger = captureLogs().logger;
  opened.push(app);
  return app;
}

/** A TCP client with these options on top (it never connects). */
const client = (options: Partial<ClientOptions>) => {
  const proxy = createClient({
    transport: Transport.TCP,
    options: { host: '127.0.0.1', port: 1 },
    ...options,
  } as ClientOptions);
  opened.push(proxy);
  return proxy;
};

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

  // Accepted when built; the codec isn't used yet.
  test('the native wire takes a text or binary codec, a plain object or a class', async () => {
    for (const c of [codec, binaryCodec, StaticCodec] satisfies Codec[]) {
      await server({ wire: 'native', codec: c });
      client({ wire: 'native', codec: c });
    }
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

  test('an unknown transport fails as one, whatever its wire', async () => {
    expect(() => createClient({ transport: 'FOO', wire: 5 } as never)).toThrow(
      'Unknown client transport: FOO',
    );
    Object.assign(hooks, { init: 0, destroy: 0, shutdown: 0 });
    await expect(server({ transport: 'FOO', wire: 5 } as never)).rejects.toThrow(
      'Unknown microservice transport: FOO',
    );
    // The app built before the transport was refused is shut down again.
    expect(hooks).toEqual({ init: 1, destroy: 1, shutdown: 1 });
  });

  test('every transport with a wire format of its own takes the option', () => {
    for (const transport of ['TCP', 'REDIS', 'NATS', 'RMQ', 'KAFKA', 'MQTT'] as const)
      for (const wire of ['native', 'nest'] as const) {
        const options = { transport, wire } as ClientOptions;
        expect(() => client(options)).not.toThrow();
      }
  });

  test('ClientsModule names the client whose options were refused', async () => {
    @Module({
      imports: [
        ClientsModule.registerAsync([
          { name: 'MATH', useFactory: () => ({ transport: Transport.TCP, codec }) },
        ]),
      ],
    })
    class AsyncModule {}
    await expect(Bunavel.create(AsyncModule)).rejects.toThrow(
      `ClientsModule: client "MATH": TCP: a codec needs wire: 'native'`,
    );
  });

  test('a hybrid app refuses the options when the microservice is connected', async () => {
    const app = await Bunavel.create(EchoModule);
    opened.push(app);
    expect(() => app.connectMicroservice({ transport: Transport.TCP, codec })).toThrow(
      "TCP: a codec needs wire: 'native'",
    );
    expect(() =>
      // @ts-expect-error in-process has no wire option.
      app.connectMicroservice({ transport: Transport.IN_PROCESS, wire: 'native' }),
    ).toThrow('`wire` has no effect on IN_PROCESS');
  });
});
