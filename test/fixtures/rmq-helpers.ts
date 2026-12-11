import { Bunavel, type ModuleImport } from 'bunavel';
import {
  createClient,
  type ClientProxy,
  type MicroserviceApplication,
  type RmqTransportOptions,
  Transport,
} from 'bunavel/microservices';
import { captureLogs } from './microservices-helpers';

export const RMQ_URL = process.env.TEST_RMQ_URL;

if (process.env.TEST_REQUIRE_SERVICES && !RMQ_URL)
  throw new Error('TEST_RMQ_URL is required when TEST_REQUIRE_SERVICES is set');

/** Optional: the management API (`http://guest:guest@host:15672`), to force-close connections. */
export const RMQ_MANAGEMENT_URL = process.env.TEST_RMQ_MANAGEMENT_URL;
/** Optional: a shell command that restarts the broker (`docker restart rmq`). */
export const RMQ_RESTART = process.env.TEST_RMQ_RESTART;

/** A queue name unique to this run, so parallel runs against one broker don't cross. */
export const uniqueQueue = (name: string): string =>
  `bunavel-test-${name}-${crypto.randomUUID().slice(0, 8)}`;

const opened: Array<{ close(): Promise<void> }> = [];

export async function closeRmq(): Promise<void> {
  for (const o of opened.splice(0).reverse()) await o.close().catch(() => {});
}

export async function startRmq(
  root: ModuleImport,
  options: RmqTransportOptions,
  drainTimeout?: number,
): Promise<{ app: MicroserviceApplication; logs: ReturnType<typeof captureLogs> }> {
  const app = await Bunavel.createMicroservice(root, {
    transport: Transport.RMQ,
    options: { urls: [RMQ_URL!], ...options },
    drainTimeout,
  });
  const logs = captureLogs();

  app.logger = logs.logger;
  opened.push(app);
  await app.listen();

  return { app, logs };
}

export function rmqClient(options: RmqTransportOptions, timeout?: number): ClientProxy {
  const client = createClient({
    transport: Transport.RMQ,
    options: { urls: [RMQ_URL!], ...options },
    timeout,
  });

  opened.push(client);

  return client;
}

/** A plain amqplib connection, for wire-level checks and inspecting queues. */
export async function rawAmqp() {
  // @ts-ignore amqplib ships its own types; imported dynamically like the transport does
  const amqp = (await import('amqplib')) as typeof import('amqplib');
  const conn = await amqp.connect(RMQ_URL!);
  const channel = await conn.createChannel();

  opened.push({ close: () => conn.close() });

  return { conn, channel };
}

/** A dead-letter queue and the queue options that send nacked messages to it. */
export async function deadLetters(queue: string) {
  const { channel } = await rawAmqp();
  const dlq = `${queue}.dead`;

  await channel.assertQueue(dlq, { autoDelete: false });
  const queueOptions = { deadLetterExchange: '', deadLetterRoutingKey: dlq };
  const received: unknown[] = [];

  await channel.consume(dlq, (m) => m && received.push(JSON.parse(m.content.toString())), {
    noAck: true,
  });

  return {
    queueOptions,
    received,
    cleanup: async () => {
      await channel.deleteQueue(dlq).catch(() => {});
      await channel.deleteQueue(queue).catch(() => {});
    },
  };
}

/**
 * Force-closes every connection the broker has open (as a broker restart drops them), once
 * at least `min` are listed.
 */
export async function closeAllConnections(min = 1): Promise<number> {
  const base = new URL(RMQ_MANAGEMENT_URL!);
  const auth = `Basic ${btoa(`${decodeURIComponent(base.username)}:${decodeURIComponent(base.password)}`)}`;

  base.username = '';
  base.password = '';
  // The management plugin lists a new connection after its next stats tick (a few seconds).
  let conns: Array<{ name: string }> = [];

  for (let i = 0; i < 150 && conns.length < min; i++) {
    if (i > 0) await Bun.sleep(100);

    const res = await fetch(new URL('/api/connections', base), {
      headers: { authorization: auth },
    });

    conns = (await res.json()) as Array<{ name: string }>;
  }

  for (const c of conns)
    await fetch(new URL(`/api/connections/${encodeURIComponent(c.name)}`, base), {
      method: 'DELETE',
      headers: { authorization: auth, 'x-reason': 'test' },
    });

  return conns.length;
}

/** Messages ready in a queue (not delivered to a consumer). */
export async function readyCount(queue: string): Promise<number> {
  const { channel } = await rawAmqp();

  return (await channel.checkQueue(queue)).messageCount;
}
