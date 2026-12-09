/**
 * When the `wire` and `codec` options are checked as an app starts: before it is built, the
 * app torn down again when its transport is refused after all, ClientsModule and hybrid apps.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module } from 'bunavel';
import {
  ClientsModule,
  createClient,
  jsonCodec,
  Transport,
  WireOptionsError,
  type ClientOptions,
  type Codec,
  type MicroserviceOptions,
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
} from './fixtures/wire-fixtures';

afterEach(closeOpened);

describe('the wire options as an app starts', () => {
  test("a codec the transport can't carry is refused before the app is built", async () => {
    hooks.init = 0;
    for (const transport of ['TCP', 'REDIS'] as const)
      await expect(
        server({ transport, wire: 'native', codec: binaryCodec } as never),
      ).rejects.toThrow(
        `${transport}: the codec "test-bytes" is binary, and ${transport} carries text`,
      );
    await expect(
      server({ transport: Transport.KAFKA, wire: 'native', codec, options: {} }),
    ).rejects.toThrow("KAFKA: codecs other than JSON aren't supported on KAFKA yet");
    expect(hooks.init).toBe(0);
  });

  test('each transport is built with the wire and codec of its options', async () => {
    const codecs: Record<string, Codec> = {
      TCP: codec,
      REDIS: codec,
      NATS: binaryCodec,
      RMQ: binaryCodec,
      MQTT: binaryCodec,
      KAFKA: jsonCodec,
    };
    for (const [transport, c] of Object.entries(codecs)) {
      const options = { transport, wire: 'native', codec: c, options: {} };
      const app = await server(options as MicroserviceOptions);
      expect((app.transport as unknown as { wire: unknown }).wire).toEqual({
        wire: 'native',
        codec: c,
      });
      const proxy = client(options as ClientOptions);
      const built = (proxy as unknown as { transport: { wire: unknown } }).transport;
      expect(built.wire).toEqual({ wire: 'native', codec: c });
    }
  });

  test('an unknown transport fails as one, whatever its wire', async () => {
    expect(() => createClient({ transport: 'FOO', wire: 5 } as never)).toThrow(
      'Unknown client transport: FOO',
    );
    Object.assign(hooks, { init: 0, beforeShutdown: 0, destroy: 0, shutdown: 0, aborted: false });
    await expect(server({ transport: 'FOO', wire: 5 } as never)).rejects.toThrow(
      'Unknown microservice transport: FOO',
    );
    // The app built before the transport was refused is shut down again: SHUTDOWN_SIGNAL
    // aborted and the shutdown hooks run, but not beforeShutdown (it never served anything).
    expect(hooks).toEqual({ init: 1, beforeShutdown: 0, destroy: 1, shutdown: 1, aborted: true });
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
    const error = await Bunavel.create(AsyncModule).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(WireOptionsError);
    expect((error as Error).message).toBe(
      `ClientsModule: client "MATH": TCP: a codec needs wire: 'native'; wire 'nest' is the JSON format of @nestjs/microservices`,
    );
  });

  test('ClientsModule passes other errors of a client on as they are', async () => {
    @Module({
      imports: [
        ClientsModule.registerAsync([
          { name: 'MATH', useFactory: () => ({ transport: 'FOO' }) as never },
        ]),
      ],
    })
    class UnknownModule {}
    const error = await Bunavel.create(UnknownModule).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).not.toBeInstanceOf(WireOptionsError);
    expect((error as Error).message).toBe('Unknown client transport: FOO');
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
