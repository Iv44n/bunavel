/**
 * Kafka on the native wire (TEST_KAFKA_BROKERS): streamed replies paced and cancelled through
 * the control topic, the right server of a group reached by its key, and `controlTopic: false`.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Module } from 'bunavel';
import {
  createClient,
  MessagePattern,
  Transport,
  type ClientOptions,
  type KafkaTransportOptions,
  type MicroserviceOptions,
} from 'bunavel/microservices';
import { KAFKA_DEFAULT_CONTROL_TOPIC } from '../packages/microservices/src/transports/kafka/kafka-control';
import { captureLogs } from './fixtures/microservices-helpers';
import {
  closeKafka,
  createTopics,
  dropTopics,
  KAFKA_BROKERS,
  kafkaOptions,
  rawReader,
  topic,
  track,
} from './fixtures/kafka-helpers';

afterEach(closeKafka);
afterAll(dropTopics);

const produced = new Map<string, number>();
let tests = 0;

async function names(partitions = 1) {
  const count = topic(`pace${++tests}.count`);

  await createTopics([count], partitions);

  return { count };
}

function module(count: string) {
  @Controller()
  class Pacing {
    @MessagePattern(count)
    async *count(n: number) {
      for (let i = 0; i < n; i++) {
        produced.set(count, (produced.get(count) ?? 0) + 1);
        yield i;
      }
    }
  }
  @Module({ controllers: [Pacing] })
  class PacingModule {}

  return PacingModule;
}

async function server(count: string, options: KafkaTransportOptions = {}) {
  const app = await Bunavel.createMicroservice(module(count), {
    transport: Transport.KAFKA,
    wire: 'native',
    options: kafkaOptions(options),
  } as MicroserviceOptions);
  const logs = captureLogs();

  app.logger = logs.logger;
  track(app);
  await app.listen();

  return { app, logs };
}

const client = (options: KafkaTransportOptions = {}) =>
  track(
    createClient({
      transport: Transport.KAFKA,
      wire: 'native',
      options: kafkaOptions(options),
      timeout: 20_000,
    } as ClientOptions),
  );

/** Reads one item, waits past the fallback, and returns how many the server made by then. */
async function heldBack(proxy: ReturnType<typeof client>, count: string, total = 50) {
  produced.set(count, 0);
  const items = proxy.send<number>(count, total, { credit: 2 })[Symbol.asyncIterator]();

  expect((await items.next()).value).toBe(0);
  await Bun.sleep(1500);
  const made = produced.get(count) ?? 0;
  const rest: number[] = [];

  for (let next = await items.next(); !next.done; next = await items.next()) rest.push(next.value);

  expect(rest).toEqual(Array.from({ length: total - 1 }, (_, i) => i + 1));

  return made;
}

describe.skipIf(!KAFKA_BROKERS)('Kafka streams through the control topic', () => {
  test('a streamed reply is paced by its client', async () => {
    const { count } = await names();

    await server(count);
    const records = await rawReader(KAFKA_DEFAULT_CONTROL_TOPIC);
    const made = await heldBack(client(), count);

    // Its credit went through the control topic, marked.
    expect(records.some((r) => r.headers['bv-wire'] === '1' && r.value?.includes('"credit"'))).toBe(
      true,
    );
    expect(made).toBeLessThanOrEqual(4);
  }, 60_000);

  test('breaking out of a stream stops its source', async () => {
    const { count } = await names();

    await server(count);
    produced.set(count, 0);

    for await (const i of client().send<number>(count, 1000, { credit: 2 })) if (i === 1) break;

    await Bun.sleep(1500);
    expect(produced.get(count)).toBeLessThanOrEqual(4);
  }, 60_000);

  test('the server of a group that sent the stream gets its credit', async () => {
    const { count } = await names(2);
    const consumer = { groupId: `${count}-group` };

    await server(count, { consumer });
    await server(count, { consumer });
    const proxy = client();

    // Each request goes to whichever server holds its partition: both are paced.
    for (let i = 0; i < 2; i++) expect(await heldBack(proxy, count)).toBeLessThanOrEqual(4);
  }, 90_000);

  test("a closing server deletes its control topic's group", async () => {
    const { count } = await names();
    const { app } = await server(count);
    const { serverId } = (app.transport as unknown as { control: { serverId: string } }).control;
    const { Admin } = (await import('@platformatic/kafka')) as unknown as {
      Admin: new (o: object) => {
        listGroups(): Promise<Map<string, unknown>>;
        close(): Promise<void>;
      };
    };
    const admin = track(
      new Admin({ clientId: `${count}-admin`, bootstrapBrokers: [KAFKA_BROKERS!] }),
    );
    const mine = async () =>
      [...(await admin.listGroups()).keys()].filter((g) => g.endsWith(serverId));

    expect(await mine()).toHaveLength(1);
    await app.close();
    expect(await mine()).toEqual([]);
  }, 60_000);

  test('with controlTopic: false streams are not paced', async () => {
    const { count } = await names();

    await server(count, { controlTopic: false });
    expect(await heldBack(client({ controlTopic: false }), count)).toBe(50);
  }, 60_000);
});
