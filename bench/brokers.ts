/**
 * Message brokers for the microservices benches, in Docker on ports nothing else uses:
 *
 *   bun bench/brokers.ts up     # starts them, waits until each accepts connections, prints the env
 *   bun bench/brokers.ts down   # removes them
 *
 * The images are the ones CI tests against. Every container is named `bunavel-bench-*`.
 */
import { $ } from 'bun';
import { connect } from 'node:net';

type Broker = { name: string; port: number; args: string[]; env: string; ready?: string[] };

const KAFKA = 49092;
const brokers: Broker[] = [
  {
    name: 'redis',
    port: 46379,
    args: ['-p', '46379:6379', 'redis:8'],
    env: 'BENCH_REDIS_URL=redis://127.0.0.1:46379',
  },
  {
    name: 'nats',
    port: 44222,
    args: ['-p', '44222:4222', 'nats:2-alpine'],
    env: 'BENCH_NATS_URL=nats://127.0.0.1:44222',
  },
  {
    name: 'rabbitmq',
    port: 45672,
    args: ['-p', '45672:5672', 'rabbitmq:4'],
    env: 'BENCH_RMQ_URL=amqp://guest:guest@127.0.0.1:45672',
    ready: ['rabbitmq-diagnostics', '-q', 'check_port_connectivity'],
  },
  {
    name: 'mosquitto',
    port: 41883,
    args: ['-p', '41883:1883', 'eclipse-mosquitto:2', 'mosquitto', '-c', '/mosquitto-no-auth.conf'],
    env: 'BENCH_MQTT_URL=mqtt://127.0.0.1:41883',
  },
  {
    name: 'kafka',
    port: KAFKA,
    // Single-node KRaft; the advertised listener is the host port, so clients on the host reach it.
    args: [
      '-p',
      `${KAFKA}:9092`,
      '-e',
      'KAFKA_NODE_ID=1',
      '-e',
      'KAFKA_PROCESS_ROLES=broker,controller',
      '-e',
      'KAFKA_LISTENERS=PLAINTEXT://:9092,CONTROLLER://:9093',
      '-e',
      `KAFKA_ADVERTISED_LISTENERS=PLAINTEXT://127.0.0.1:${KAFKA}`,
      '-e',
      'KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER',
      '-e',
      'KAFKA_LISTENER_SECURITY_PROTOCOL_MAP=PLAINTEXT:PLAINTEXT,CONTROLLER:PLAINTEXT',
      '-e',
      'KAFKA_CONTROLLER_QUORUM_VOTERS=1@localhost:9093',
      '-e',
      'KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1',
      '-e',
      'KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR=1',
      '-e',
      'KAFKA_TRANSACTION_STATE_LOG_MIN_ISR=1',
      '-e',
      'KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS=0',
      'apache/kafka:4.3.1',
    ],
    env: `BENCH_KAFKA_BROKERS=127.0.0.1:${KAFKA}`,
    ready: ['/opt/kafka/bin/kafka-broker-api-versions.sh', '--bootstrap-server', 'localhost:9092'],
  },
];
const container = (b: Broker) => `bunavel-bench-${b.name}`;

const accepts = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, '127.0.0.1');

    socket.once('connect', () => (socket.destroy(), resolve(true)));
    socket.once('error', () => resolve(false));
  });

async function ready(b: Broker) {
  for (let i = 0; i < 120; i++) {
    const open = await accepts(b.port);
    const ok =
      open &&
      (!b.ready ||
        (await $`docker exec ${container(b)} ${b.ready}`.quiet().nothrow()).exitCode === 0);

    if (ok) return;

    await Bun.sleep(1000);
  }

  throw new Error(`${b.name} didn't come up`);
}

const command = process.argv[2];

if (command === 'up') {
  for (const b of brokers) {
    await $`docker rm -f ${container(b)}`.quiet().nothrow();
    await $`docker run -d --name ${container(b)} ${b.args}`.quiet();
  }

  for (const b of brokers) await ready(b);

  console.log(brokers.map((b) => b.env).join('\n'));
} else if (command === 'down') {
  await $`docker rm -f ${brokers.map(container)}`.quiet().nothrow();
} else {
  console.error('usage: bun bench/brokers.ts up|down');
  process.exit(1);
}
