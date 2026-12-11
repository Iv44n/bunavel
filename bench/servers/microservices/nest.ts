// @nestjs/microservices request-reply, server and client in this process, with the payload,
// warm-up (and a discarded first round) and concurrencies of bench/microservices.ts. Runs on
// Node (dist/) or Bun; prints one JSON line with every sample and every failed transport
// (bench/microservices-nest.ts aggregates them).
import 'reflect-metadata';
import { Controller, Module, type INestMicroservice } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  ClientProxyFactory,
  MessagePattern,
  Transport,
  type ClientKafka,
  type ClientProxy,
  type MicroserviceOptions,
} from '@nestjs/microservices';
import { firstValueFrom } from 'rxjs';

const env = (name: string) => process.env[`BENCH_${name}`] ?? process.env[`TEST_${name}`];
const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 3);
const SECONDS = Number(process.env.BENCH_SECONDS ?? 3);
const CONCURRENCY = [1, 64];
const run = crypto.randomUUID().slice(0, 8);
const PATTERN = `bench.${run}.echo`;
const PAD = Number(process.env.BENCH_PAD ?? 0);
const PAYLOAD = {
  id: 42,
  name: 'Ada Lovelace',
  tags: ['math', 'engines'],
  active: true,
  ...(PAD > 0 ? { pad: 'x'.repeat(PAD) } : {}),
};

@Controller()
class Echo {
  @MessagePattern(PATTERN)
  echo(data: unknown) {
    return data;
  }
}
@Module({ controllers: [Echo] })
class EchoModule {}

type Bench = { transport: string; server: MicroserviceOptions; client: MicroserviceOptions };

function benches(): Bench[] {
  const tcp = { host: '127.0.0.1', port: Number(process.env.BENCH_NEST_TCP_PORT ?? 47_001) };
  const out: Bench[] = [
    {
      transport: 'TCP',
      server: { transport: Transport.TCP, options: tcp },
      client: { transport: Transport.TCP, options: tcp },
    },
  ];
  const same = (transport: string, options: MicroserviceOptions) =>
    out.push({ transport, server: options, client: options });
  const redis = env('REDIS_URL');

  if (redis) {
    const url = new URL(redis);

    same('REDIS', {
      transport: Transport.REDIS,
      options: { host: url.hostname, port: Number(url.port || 6379) },
    });
  }

  const nats = env('NATS_URL');

  if (nats) same('NATS', { transport: Transport.NATS, options: { servers: [nats] } });

  const rmq = env('RMQ_URL');

  if (rmq)
    same('RMQ', {
      transport: Transport.RMQ,
      options: { urls: [rmq], queue: `bench-nest-${run}`, queueOptions: { autoDelete: true } },
    });

  const mqtt = env('MQTT_URL');

  if (mqtt) same('MQTT', { transport: Transport.MQTT, options: { url: mqtt } });

  const kafka = env('KAFKA_BROKERS');

  if (kafka) {
    const client = { brokers: kafka.split(','), clientId: `bench-nest-${run}` };

    out.push({
      transport: 'KAFKA',
      server: {
        transport: Transport.KAFKA,
        options: { client, consumer: { groupId: `bench-nest-${run}-server` } },
      },
      client: {
        transport: Transport.KAFKA,
        options: { client, consumer: { groupId: `bench-nest-${run}-client` } },
      },
    });
  }

  return out;
}

async function measure(client: ClientProxy, concurrency: number) {
  const latencies: number[] = [];
  const end = performance.now() + SECONDS * 1000;

  const loop = async () => {
    while (performance.now() < end) {
      const started = performance.now();

      await firstValueFrom(client.send(PATTERN, PAYLOAD));
      latencies.push(performance.now() - started);
    }
  };

  const began = performance.now();

  await Promise.all(Array.from({ length: concurrency }, loop));
  const elapsed = (performance.now() - began) / 1000;

  latencies.sort((a, b) => a - b);
  const at = (q: number) =>
    latencies[Math.min(latencies.length - 1, Math.floor(q * latencies.length))]!;

  return { rps: latencies.length / elapsed, p50: at(0.5), p99: at(0.99) };
}

/** Kafka topics have to exist before Nest's consumers subscribe (they don't create them). */
async function createKafkaTopics() {
  const { Kafka } = await import('kafkajs');
  const admin = new Kafka({ brokers: env('KAFKA_BROKERS')!.split(','), logLevel: 0 }).admin();

  await admin.connect();
  await admin.createTopics({
    topics: [{ topic: PATTERN }, { topic: `${PATTERN}.reply` }],
    waitForLeaders: true,
  });
  await admin.disconnect();
}

async function once(bench: Bench) {
  if (bench.transport === 'KAFKA') await createKafkaTopics();

  const app: INestMicroservice = await NestFactory.createMicroservice(EchoModule, {
    ...bench.server,
    logger: false,
  });

  await app.listen();
  const proxy = ClientProxyFactory.create(bench.client as never) as ClientProxy;

  if (bench.transport === 'KAFKA') (proxy as unknown as ClientKafka).subscribeToResponseOf(PATTERN);

  await proxy.connect();

  try {
    for (let i = 0; i < 200; i++) await firstValueFrom(proxy.send(PATTERN, PAYLOAD));

    const results: Record<number, Awaited<ReturnType<typeof measure>>> = {};

    for (const c of CONCURRENCY) results[c] = await measure(proxy, c);

    return results;
  } finally {
    await proxy.close();
    await app.close();
  }
}

const only = process.env.BENCH_ONLY?.split(',');
const samples: Record<string, Array<Awaited<ReturnType<typeof once>>>> = {};
const failed: Array<{ transport: string; error: string }> = [];
const transports: string[] = [];

for (const bench of benches().filter((b) => !only || only.includes(b.transport))) {
  transports.push(bench.transport);

  try {
    // Round 0 is the warm-up (first connections, Kafka's group joins), discarded.
    for (let round = 0; round <= ROUNDS; round++) {
      const result = await once(bench);

      if (round > 0) (samples[bench.transport] ??= []).push(result);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    console.error(`${bench.transport}: ${message}`);
    failed.push({ transport: bench.transport, error: message });
    delete samples[bench.transport];
  }
}

console.log(
  JSON.stringify({ payloadBytes: JSON.stringify(PAYLOAD).length, transports, samples, failed }),
);
process.exit(0);
