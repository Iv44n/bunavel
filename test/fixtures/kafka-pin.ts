/**
 * A Kafka server whose stream is opened again after a rebalance, with records of partitions
 * it has committed nothing on still in the stream's buffer (test/microservices-kafka-restream).
 */
import { Controller, Module } from 'bunavel';
import { EventPattern } from 'bunavel/microservices';
import { until } from './microservices-helpers';
import {
  brokers,
  createTopics,
  rawProducer,
  runId,
  startKafka,
  topic,
  track,
} from './kafka-helpers';

interface Internals {
  consumer: {
    on(event: 'consumer:group:join', fn: () => void): void;
    assignments: Array<{ topic: string; partitions: number[] }> | null;
  };
  stream: { readableLength: number; destroy(error: Error): void };
  restream(): void;
}
interface RawStream {
  on(event: 'data', fn: (m: { value: Buffer }) => void): void;
  close(): Promise<void>;
}

let runs = 0;

/**
 * Partition 0's records (400 ms each) fill the queue, so the stream pauses with partitions
 * 1–3 buffered; another member joins the group; then the stream is opened again, through a
 * stream error or a refetch. Returns the records not handled (by either member) of the
 * partitions that must not lose any: all of them reading from the start, else those this
 * server kept (a partition with no commit that moves reads from the log end on its new owner).
 */
export async function reopenAfterRebalance(
  fromBeginning: boolean,
  how: 'error' | 'refetch',
): Promise<string[]> {
  const t = topic(`pin${++runs}`);
  const group = `${runId}-pin${runs}`;

  await createTopics([t], 4, false);
  const ok = new Set<string>();

  @Controller()
  class Events {
    @EventPattern(t)
    async on(data: { id: string; hold?: number }) {
      if (data.hold) await Bun.sleep(data.hold);

      ok.add(data.id);
    }
  }
  @Module({ controllers: [Events] })
  class EventsModule {}
  const producer = await rawProducer();

  if (fromBeginning) await producer.batch(t, [{ value: { id: 'old' }, partition: 0 }]);

  const { app } = await startKafka(EventsModule, {
    client: { retry: { initialRetryTime: 100, maxRetryTime: 300 } },
    consumer: { groupId: group },
    maxBufferedMessages: 10,
    subscribe: { fromBeginning },
  });

  await Bun.sleep(1500);
  const server = app.transport as unknown as Internals;
  let joins = 0;

  server.consumer.on('consumer:group:join', () => joins++);
  const p0 = Array.from({ length: 30 }, (_, i) => `a${i}`);
  const rest = [1, 2, 3].map((p) => Array.from({ length: 40 }, (_, i) => `p${p}-${i}`));

  await producer.batch(t, [
    ...p0.map((id) => ({ value: { id, hold: 400 }, partition: 0 })),
    ...rest.flat().map((id) => {
      const partition = Number(id[1]);

      return { value: partition === 1 ? { id, hold: 400 } : { id }, partition };
    }),
  ]);
  await until(() => server.stream.readableLength > 0, 5000);
  await Bun.sleep(300);
  // Another member joins: every member rejoins, and this one keeps some partitions.
  const { Consumer } = (await import('@platformatic/kafka')) as unknown as {
    Consumer: new (o: object) => {
      consume(o: object): Promise<RawStream>;
      close(force?: boolean): Promise<void>;
    };
  };
  const other = track(
    new Consumer({
      clientId: `${runId}-other`,
      groupId: `${group}-server`,
      bootstrapBrokers: brokers(),
      sessionTimeout: 6000,
      heartbeatInterval: 500,
    }),
  );
  const otherStream = await other.consume({
    topics: [t],
    mode: 'committed',
    fallbackMode: fromBeginning ? 'earliest' : 'latest',
    autocommit: false,
  });

  track({ close: () => otherStream.close() });
  otherStream.on('data', (m) => ok.add((JSON.parse(m.value.toString()) as { id: string }).id));
  await until(() => joins > 0, 15000);
  await Bun.sleep(300);

  if (how === 'error') server.stream.destroy(new Error('forced stream error'));
  else server.restream();

  const kept = new Set(server.consumer.assignments?.flatMap((a) => a.partitions) ?? []);
  const must = [
    ...(fromBeginning || kept.has(0) ? p0 : []),
    ...rest.filter((_, i) => fromBeginning || kept.has(i + 1)).flat(),
  ];

  await until(() => must.every((id) => ok.has(id)), 45000);

  return must.filter((id) => !ok.has(id));
}
