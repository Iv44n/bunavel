import { Bunavel, Controller, Module, type ModuleImport } from 'bunavel';
import {
  createClient,
  EventPattern,
  Transport,
  type KafkaContext,
  type ClientProxy,
  type KafkaTransportOptions,
  type MicroserviceApplication,
} from 'bunavel/microservices';
import { hasProtocolError } from '../../packages/microservices/src/transports/kafka/kafka-startup';
import { captureLogs } from './microservices-helpers';

export const KAFKA_BROKERS = process.env.TEST_KAFKA_BROKERS;

if (process.env.TEST_REQUIRE_SERVICES && !KAFKA_BROKERS)
  throw new Error('TEST_KAFKA_BROKERS is required when TEST_REQUIRE_SERVICES is set');

export const brokers = (): string[] => (KAFKA_BROKERS ?? '').split(',').filter(Boolean);

/** Topic and group names unique to this run, so parallel runs on one broker don't cross. */
export const runId = `t${crypto.randomUUID().slice(0, 8)}`;
export const topic = (name: string) => `${runId}.${name}`;

interface AdminLike {
  createTopics(options: {
    topics: string[];
    partitions: number;
    replicas: number;
  }): Promise<unknown>;
  deleteTopics(options: { topics: string[] }): Promise<unknown>;
  metadata(options: {
    topics: string[];
    forceUpdate?: boolean;
    autocreateTopics?: boolean;
  }): Promise<{
    topics: Map<string, { partitions: Array<{ leader: number }> }>;
  }>;
  close(): Promise<void>;
}

let admin: AdminLike | undefined;
const created = new Set<string>();

async function getAdmin(): Promise<AdminLike> {
  if (admin) return admin;

  const { Admin } = (await import('@platformatic/kafka')) as unknown as {
    Admin: new (o: object) => AdminLike;
  };

  admin = new Admin({
    clientId: `${runId}-admin`,
    bootstrapBrokers: brokers(),
  });

  return admin;
}

/** Creates topics (with their `.reply` topics) with `partitions` partitions each. */
export async function createTopics(names: string[], partitions = 1, replies = true): Promise<void> {
  const all = names.flatMap((n) => (replies ? [n, `${n}.reply`] : [n]));
  const fresh = all.filter((n) => !created.has(n));

  if (fresh.length === 0) return;

  const a = await getAdmin();

  // A retried request may find the topics its first attempt created.
  await a.createTopics({ topics: fresh, partitions, replicas: 1 }).catch((error: unknown) => {
    if (!hasProtocolError(error, 'TOPIC_ALREADY_EXISTS')) throw error;
  });

  for (const n of fresh) created.add(n);

  // Wait until every partition has a leader: clients that look the topics up at once (kafkajs
  // fails on an unknown partition) see them.
  const end = Date.now() + 15000;

  for (;;) {
    const ready = await a
      .metadata({ topics: fresh, forceUpdate: true, autocreateTopics: false })
      .then((m) =>
        fresh.every((n) => {
          const parts = m.topics.get(n)?.partitions ?? [];

          return parts.length === partitions && parts.every((p) => p && p.leader >= 0);
        }),
      )
      .catch(() => false);

    if (ready || Date.now() > end) break;

    await Bun.sleep(100);
  }
}

export async function dropTopics(): Promise<void> {
  if (!admin) return;

  const names = [...created];

  created.clear();

  if (names.length) await admin.deleteTopics({ topics: names }).catch(() => {});

  await admin.close().catch(() => {});
  admin = undefined;
}

const opened: Array<{ close(): Promise<void> }> = [];

export function track<T extends { close(): Promise<void> }>(item: T): T {
  opened.push(item);

  return item;
}

export async function closeKafka(): Promise<void> {
  for (const item of opened.splice(0).reverse()) await item.close().catch(() => {});
}

/** A started Kafka microservice in group `<group>-server`. */
export async function startKafka(
  root: ModuleImport,
  options: KafkaTransportOptions = {},
  drainTimeout?: number,
): Promise<{
  app: MicroserviceApplication;
  logs: ReturnType<typeof captureLogs>;
}> {
  const app = await Bunavel.createMicroservice(root, {
    transport: Transport.KAFKA,
    options: kafkaOptions(options),
    drainTimeout,
  });
  const logs = captureLogs();

  app.logger = logs.logger;
  track(app);
  await app.listen();

  return { app, logs };
}

export function kafkaClient(options: KafkaTransportOptions = {}, timeout?: number): ClientProxy {
  return track(
    createClient({
      transport: Transport.KAFKA,
      options: kafkaOptions(options),
      timeout,
    }),
  );
}

let groups = 0;

/** Brokers, a group of its own (unless given), and quick timings for tests. */
export function kafkaOptions(options: KafkaTransportOptions = {}): KafkaTransportOptions {
  return {
    ...options,
    client: { brokers: brokers(), clientId: runId, ...options.client },
    consumer: {
      groupId: `${runId}-g${++groups}`,
      sessionTimeout: 6000,
      rebalanceTimeout: 8000,
      heartbeatInterval: 500,
      maxWaitTimeInMs: 100,
      ...options.consumer,
    },
    subscribe: { fromBeginning: true, ...options.subscribe },
  };
}

interface RawMessage {
  key: Buffer | null;
  value: Buffer | null;
  headers: Map<Buffer, Buffer>;
  partition: number;
  offset: bigint;
}
interface RawStream {
  on(event: 'data', fn: (m: RawMessage) => void): void;
  close(): Promise<void>;
}
interface RawConsumer {
  consume(o: object): Promise<RawStream>;
  close(force?: boolean): Promise<void>;
}
interface RawProducer {
  send(o: { messages: object[] }): Promise<unknown>;
  close(force?: boolean): Promise<void>;
}

/** A plain platformatic producer, for wire-level tests. */
export async function rawProducer() {
  const { Producer } = (await import('@platformatic/kafka')) as unknown as {
    Producer: new (o: object) => RawProducer;
  };
  const producer = track(
    new Producer({
      clientId: `${runId}-raw`,
      bootstrapBrokers: brokers(),
      autocreateTopics: true,
    }),
  );

  return {
    /** Sends JSON values in one batch, each to its partition. */
    batch(topicName: string, records: Array<{ value: unknown; partition: number }>) {
      return producer.send({
        messages: records.map((r) => ({
          topic: topicName,
          partition: r.partition,
          value: Buffer.from(JSON.stringify(r.value)),
        })),
      });
    },
    /** Sends one record; header values and the value are UTF-8 unless Buffers. */
    send(
      topicName: string,
      value: string | Buffer | null,
      headers: Record<string, string | Buffer> = {},
      extra: { key?: string; partition?: number } = {},
    ) {
      const map = new Map<Buffer, Buffer>();

      for (const [k, v] of Object.entries(headers))
        map.set(Buffer.from(k), Buffer.isBuffer(v) ? v : Buffer.from(v));

      return producer.send({
        messages: [
          {
            topic: topicName,
            value: value === null ? null : Buffer.isBuffer(value) ? value : Buffer.from(value),
            headers: map,
            ...(extra.key !== undefined ? { key: Buffer.from(extra.key) } : {}),
            ...(extra.partition !== undefined ? { partition: extra.partition } : {}),
          },
        ],
      });
    },
  };
}

/** Every record of `topicName` from the start, collected as they arrive (headers as text). */
export async function rawReader(topicName: string) {
  const { Consumer } = (await import('@platformatic/kafka')) as unknown as {
    Consumer: new (o: object) => RawConsumer;
  };
  const consumer = track(
    new Consumer({
      clientId: `${runId}-reader`,
      groupId: `${runId}-reader-${++groups}`,
      bootstrapBrokers: brokers(),
      maxWaitTime: 100,
    }),
  );
  const records: Array<{
    value: string | null;
    headers: Record<string, string>;
    partition: number;
    offset: bigint;
  }> = [];
  const stream = await consumer.consume({
    topics: [topicName],
    mode: 'earliest',
    autocommit: true,
  });

  track({ close: () => stream.close() });
  stream.on('data', (m) => {
    const headers: Record<string, string> = {};

    for (const [k, v] of m.headers) headers[k.toString()] = v.toString();

    records.push({
      value: m.value?.toString() ?? null,
      headers,
      partition: m.partition,
      offset: m.offset,
    });
  });

  return records;
}

export interface Seen {
  server: string;
  id: string;
  partition: number;
}

/** A module whose event handler on `name` records what it sees, after `delay(id)` ms. */
export function eventModule(
  name: string,
  server: string,
  seen: Seen[],
  delay: (id: string) => number,
) {
  @Controller()
  class Events {
    @EventPattern(name)
    async on(data: { id: string }, ctx: KafkaContext) {
      await Bun.sleep(delay(data.id));
      seen.push({ server, id: data.id, partition: ctx.getPartition() });
    }
  }
  @Module({ controllers: [Events] })
  class EventsModule {}

  return EventsModule;
}

export const groupOf = (name: string) => ({
  consumer: { groupId: `${name}-group` },
});
