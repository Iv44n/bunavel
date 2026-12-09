/**
 * Kafka on the native wire (TEST_KAFKA_BROKERS): record values are the codec's encoding, read
 * back exactly; records carry the marker; unmarked records (a topic's history, other
 * producers, clients on the 'nest' wire) are still read, and answered, the 'nest' way.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  EventPattern,
  MessagePattern,
  Transport,
  type BinaryCodec,
  type ClientOptions,
  type MicroserviceOptions,
} from 'bunavel/microservices';
import { captureLogs, until } from './fixtures/microservices-helpers';
import {
  closeKafka,
  createTopics,
  dropTopics,
  KAFKA_BROKERS,
  kafkaOptions,
  rawProducer,
  rawReader,
  topic,
  track,
} from './fixtures/kafka-helpers';

afterEach(closeKafka);
afterAll(dropTopics);

/** JSON behind a 0xB1 byte. */
const tagged: BinaryCodec = {
  name: 'tagged',
  contentType: 'application/x-tagged',
  binary: true,
  encode: (value) => Buffer.concat([Uint8Array.of(0xb1), Buffer.from(JSON.stringify(value))]),
  decode: (data) => {
    if (data[0] !== 0xb1) throw new Error('not tagged');
    return JSON.parse(Buffer.from(data.subarray(1)).toString());
  },
};

let tests = 0;

/** Topics of their own for one test: a request topic (`echo`) and an event topic (`seen`). */
async function topics() {
  const n = ++tests;
  const names = { echo: topic(`native${n}.echo`), seen: topic(`native${n}.seen`) };
  await createTopics(Object.values(names));
  return names;
}

function module(names: { echo: string; seen: string }, seen: unknown[]) {
  @Controller()
  class Native {
    @MessagePattern(names.echo)
    echo(data: unknown) {
      return data;
    }
    @EventPattern(names.seen)
    seen(data: unknown) {
      seen.push(data);
    }
  }
  @Module({ controllers: [Native] })
  class NativeModule {}
  return NativeModule;
}

async function server(names: { echo: string; seen: string }, wire: Partial<MicroserviceOptions>) {
  const seen: unknown[] = [];
  const app = await Bunavel.createMicroservice(module(names, seen), {
    transport: Transport.KAFKA,
    options: kafkaOptions(),
    ...wire,
  } as MicroserviceOptions);
  const logs = captureLogs();
  app.logger = logs.logger;
  track(app);
  await app.listen();
  return { app, logs, seen };
}

const client = (wire: Partial<ClientOptions>, timeout = 10_000) =>
  track(
    createClient({
      transport: Transport.KAFKA,
      options: kafkaOptions(),
      timeout,
      ...wire,
    } as ClientOptions),
  );

const values = [42, true, '[1]', '42', 'text', null, { a: [1, 'b'] }, [1, 2], 0, false];

describe.skipIf(!KAFKA_BROKERS)('Kafka on the native wire', () => {
  test('values come back exactly as they were sent', async () => {
    const names = await topics();
    await server(names, { wire: 'native' });
    const native = client({ wire: 'native' });
    for (const value of values) expect(await native.send(names.echo, value)).toEqual(value);
  }, 60_000);

  test('a binary codec carries values too', async () => {
    const names = await topics();
    await server(names, { wire: 'native', codec: tagged });
    const native = client({ wire: 'native', codec: tagged });
    expect(await native.send(names.echo, { é: '😀', n: 1.5 })).toEqual({ é: '😀', n: 1.5 });
    expect(await native.send(names.echo, '7')).toBe('7');
  }, 60_000);

  test('records carry the marker and the codec encoding', async () => {
    const names = await topics();
    const records = await rawReader(names.seen);
    await client({ wire: 'native' }).emit(names.seen, 'x');
    await until(() => records.length === 1, 20_000);
    expect(records[0]!.value).toBe('"x"');
    expect(records[0]!.headers).toMatchObject({
      'bv-wire': '1',
      'content-type': 'application/json',
    });
  }, 60_000);

  test("unmarked records are read the 'nest' way", async () => {
    const names = await topics();
    const { seen } = await server(names, { wire: 'native', codec: tagged });
    const producer = await rawProducer();
    await producer.send(names.seen, '42');
    await producer.send(names.seen, '{"a":1}');
    await until(() => seen.length === 2, 20_000);
    expect(seen).toEqual(['42', { a: 1 }]);
  }, 60_000);

  test("a client on the 'nest' wire is answered in its format", async () => {
    const names = await topics();
    await server(names, { wire: 'native', codec: tagged });
    const nest = client({ wire: 'nest' });
    // The 'nest' wire's own reading: a number arrives as text.
    expect(await nest.send(names.echo, 42)).toBe('42');
    expect(await nest.send(names.echo, { a: 1 })).toEqual({ a: 1 });
  }, 60_000);

  test('a record of another codec is skipped, and logged', async () => {
    const names = await topics();
    const { logs, seen } = await server(names, { wire: 'native' });
    await client({ wire: 'native', codec: tagged }).emit(names.seen, 1);
    await until(() => logs.errors.length > 0, 20_000);
    expect(logs.errors[0]!.message).toContain(
      'KAFKA: a message encoded as "application/x-tagged"; this side\'s codec "json" reads "application/json"',
    );
    expect(seen).toEqual([]);
  }, 60_000);
});
