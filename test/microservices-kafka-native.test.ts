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
import { KafkaClientTransport } from 'bunavel/microservices/kafka';
import { captureLogs, until } from './fixtures/microservices-helpers';
import { KafkaControlReader } from '../packages/microservices/src/transports/kafka/kafka-control';
import { jsonCodec } from '../packages/microservices/src/wire/json-codec';
import { KafkaParser } from '../packages/microservices/src/transports/kafka/kafka-parser';
import { readMarker } from '../packages/microservices/src/wire/wire-marker';
import {
  serializeRecord,
  toProduced,
} from '../packages/microservices/src/transports/kafka/kafka-serializer';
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

describe('Kafka stream control', () => {
  test('a client can tell servers to pace or stop only with the control topic', () => {
    expect(new KafkaClientTransport({}, { wire: 'native' }).control).toBeFunction();
    // Without one, a request given up has nothing to wait for: no control at all.
    expect(new KafkaClientTransport({}, { wire: 'nest' }).control).toBeUndefined();
    expect(
      new KafkaClientTransport({ controlTopic: false }, { wire: 'native' }).control,
    ).toBeUndefined();
  });
});

describe('Kafka record headers', () => {
  test("a record's headers are its own copy, on either wire", () => {
    for (const codec of [undefined, jsonCodec]) {
      const headers = { kafka_replyTopic: 'x.reply', trace: 't1' };
      const record = serializeRecord({ value: 1, headers }, codec);

      record.headers['kafka_nest-isDisposed'] = '1';
      delete record.headers.kafka_replyTopic;
      expect(headers).toEqual({ kafka_replyTopic: 'x.reply', trace: 't1' });
    }
  });
});

describe('Kafka native values', () => {
  /** A value as a native record goes out and is read back, with `headers`. */
  function roundTrip(value: unknown, headers: Record<string, string> = {}) {
    const produced = toProduced('t', serializeRecord({ value, headers }, jsonCodec));
    const parsed = new KafkaParser(undefined, { wire: 'native', codec: jsonCodec }).parse({
      topic: 't',
      partition: 0,
      offset: 0n,
      timestamp: 0n,
      key: null,
      value: produced.value,
      headerEntries: [...produced.headers!],
    } as never);

    return parsed.message;
  }

  test('bytes go as they are and come back as a Buffer, with their own content-type', () => {
    const bytes = Buffer.from([0, 255, 1, 0x7b]);
    const read = roundTrip(bytes, { 'content-type': 'application/avro' });

    expect(Buffer.isBuffer(read.value)).toBe(true);
    expect(read.value).toEqual(bytes);
    expect(read.headers['content-type']).toBe('application/avro');
    expect(roundTrip(new Uint8Array([9, 8, 7])).value).toEqual(Buffer.from([9, 8, 7]));
    // Other values are still the codec's encoding, read back exactly.
    expect(roundTrip({ n: 1 }).value).toEqual({ n: 1 });
  });

  test("headers forwarded from a native record don't carry its marker into a new one", () => {
    const forwarded = {
      'bv-wire': '1',
      'bv-bytes': '1',
      'content-type': 'application/json',
      trace: 't1',
    };

    // The 'nest' wire: headers go as they are.
    expect(serializeRecord({ value: 1, headers: forwarded }).headers).toEqual(forwarded);
    // Bytes: a forwarded codec record's type (its marker had no bv-bytes) isn't theirs...
    const { 'bv-bytes': _bytes, ...fromCodecRecord } = forwarded;
    const bytes = toProduced(
      't',
      serializeRecord({ value: Buffer.from([1]), headers: fromCodecRecord }, jsonCodec),
    );
    const read = Object.fromEntries(
      [...bytes.headers!].map(([k, v]) => [k.toString(), v.toString()]),
    );

    expect(read['content-type']).toBe('application/octet-stream');
    // ...one set on this record is.
    const own = serializeRecord(
      { value: Buffer.from([1]), headers: { 'content-type': 'image/png' } },
      jsonCodec,
    );

    expect(String(own.headers['content-type'])).toBe('image/png');
  });

  test("a relayed bytes record keeps its content type; a header's case doesn't double it", () => {
    const relayed = { 'bv-wire': '1', 'bv-bytes': '1', 'content-type': 'image/png', trace: 't1' };
    const out = serializeRecord({ value: Buffer.from([1]), headers: relayed }, jsonCodec);

    expect(out.headers).toEqual({
      trace: 't1',
      'content-type': 'image/png',
      'bv-wire': Buffer.from('1'),
      'bv-bytes': Buffer.from('1'),
    });
    const cased = serializeRecord(
      { value: Buffer.from([1]), headers: { 'Content-Type': 'image/png' } },
      jsonCodec,
    );

    expect(Object.keys(cased.headers).filter((k) => k.toLowerCase() === 'content-type')).toEqual([
      'content-type',
    ]);
    expect(String(cased.headers['content-type'])).toBe('image/png');
    // A codec value: the marker's type, once.
    const codec = serializeRecord(
      { value: 1, headers: { 'Content-Type': 'text/plain' } },
      jsonCodec,
    );

    expect(Object.keys(codec.headers).filter((k) => k.toLowerCase() === 'content-type')).toEqual([
      'content-type',
    ]);
  });

  test("a new native record carries no forwarded credit or flow; the 'nest' wire passes headers as they are", () => {
    const forwarded = { 'bv-credit': '64', 'bv-flow': 'server-1', trace: 't1' };
    const out = serializeRecord({ value: 1, headers: forwarded }, jsonCodec);

    expect(Object.keys(out.headers).sort()).toEqual(['bv-wire', 'content-type', 'trace']);
    const nest = { 'Content-Type': 'a', 'content-type': 'b', 'bv-wire': '1', trace: 't1' };

    expect(serializeRecord({ value: 1, headers: nest }).headers).toEqual(nest);
  });

  test("a forwarded bv-bytes header doesn't make a codec value read as bytes", () => {
    expect(roundTrip({ n: 1 }, { 'bv-bytes': '1' }).value).toEqual({ n: 1 });
  });

  test('bytes without a content-type of their own are application/octet-stream, which an older peer refuses', () => {
    const produced = toProduced('t', serializeRecord(Buffer.from('{"n":1}'), jsonCodec));
    const headers = Object.fromEntries(
      [...produced.headers!].map(([k, v]) => [k.toString(), v.toString()]),
    );

    expect(headers['content-type']).toBe('application/octet-stream');
    // A native peer from before bytes records reads the marker alone: refused, not misread.
    const older = readMarker(headers['bv-wire'], headers['content-type'], jsonCodec, 'KAFKA');

    expect(older.kind).toBe('refused');
  });
});

describe('Kafka control topic reader', () => {
  test('a control stream that fails is opened again', async () => {
    const { EventEmitter } = await import('node:events');
    const streams: Array<InstanceType<typeof EventEmitter>> = [];

    class FakeConsumer {
      async metadata() {}
      async consume() {
        const stream = Object.assign(new EventEmitter(), { close: async () => {} });

        streams.push(stream);

        return stream;
      }
      async close() {}
    }
    class FakeAdmin {
      async deleteGroups() {}
      async close() {}
    }
    const reader = KafkaControlReader.of({}, { wire: 'native', codec: jsonCodec }, {
      log: () => {},
      error: () => {},
      warn: () => {},
      debug: () => {},
    } as never)!;
    const received: unknown[] = [];
    const dispatcher = { dispatch: (packet: unknown) => void received.push(packet) } as never;
    const kafka = { Consumer: FakeConsumer, Admin: FakeAdmin } as never;
    const opening = reader.open(kafka, {}, 'c', 'g', dispatcher);

    await until(() => streams.length === 1, 1000);
    streams[0]!.emit('offsets');
    await opening;
    const record = (credit: number) => ({
      key: Buffer.from(reader.serverId),
      value: Buffer.from(JSON.stringify({ id: 'r1', credit })),
      headerEntries: [
        [Buffer.from('bv-wire'), Buffer.from('1')],
        [Buffer.from('content-type'), Buffer.from('application/json')],
      ],
    });

    streams[0]!.emit('data', record(4));
    streams[0]!.emit('error', new Error('broker gone'));
    await until(() => streams.length === 2, 3000);
    streams[1]!.emit('data', record(8));
    expect(received).toEqual([
      { id: 'r1', credit: 4 },
      { id: 'r1', credit: 8 },
    ]);
    await reader.close();
  });
});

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
