/**
 * Paced streams and cancels against the reference implementation (TEST_NEST_DIR): its server
 * ignores a request's `credit`, never answers `flow`, so a bunavel client never sends it a
 * ControlPacket; breaking out of its stream, or reading it slowly, works as before and logs
 * nothing there. Over TCP, and Redis, NATS and RabbitMQ when their URLs are set.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { createClient, Transport, type ClientProxy } from 'bunavel/microservices';
import { closeEdge, freePort, track } from './fixtures/microservices-edge';

afterEach(closeEdge);

const NEST_DIR = process.env.TEST_NEST_DIR;
const REDIS_URL = process.env.TEST_REDIS_URL;
const NATS_URL = process.env.TEST_NATS_URL;
const RMQ_URL = process.env.TEST_RMQ_URL;
const nodeEnv = { ...process.env, NODE_PATH: NEST_DIR ? join(NEST_DIR, 'node_modules') : '' };
const fixture = join(import.meta.dir, 'fixtures', 'nest-microservices', 'server.cjs');

/** The reference server fixture; its output (stdout and stderr) collected. */
async function referenceServer(kind: string, target: string, queue = '') {
  const child = Bun.spawn(['node', fixture, kind, target, queue], {
    env: nodeEnv,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  track({
    close: async () => {
      child.kill('SIGTERM');
      await child.exited;
    },
  });
  const output: string[] = [];

  void (async () => {
    const decoder = new TextDecoder();

    for await (const chunk of child.stderr) output.push(decoder.decode(chunk));
  })();

  const reader = child.stdout.getReader();
  let printed = '';

  while (!printed.includes('READY')) {
    const { value, done } = await reader.read();

    if (done) throw new Error(`Reference server exited: ${output.join('')}`);

    printed += new TextDecoder().decode(value);
  }

  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();

      if (done) return;

      output.push(new TextDecoder().decode(value));
    }
  })();

  return output;
}

type Kind = 'tcp' | 'redis' | 'nats' | 'rmq';
const kinds: Array<{ kind: Kind; enabled: boolean }> = [
  { kind: 'tcp', enabled: true },
  { kind: 'redis', enabled: Boolean(REDIS_URL) },
  { kind: 'nats', enabled: Boolean(NATS_URL) },
  { kind: 'rmq', enabled: Boolean(RMQ_URL) },
];

async function start(kind: Kind): Promise<{ client: ClientProxy; output: string[] }> {
  const queue = `bunavel-stream-interop-${crypto.randomUUID().slice(0, 8)}`;

  if (kind === 'tcp') {
    const port = freePort();
    const output = await referenceServer('tcp', String(port));
    const client = createClient({
      transport: Transport.TCP,
      wire: 'nest',
      options: { host: '127.0.0.1', port },
    });

    return { client: track(client), output };
  }

  if (kind === 'redis') {
    const output = await referenceServer('redis', REDIS_URL!);

    return {
      client: track(
        createClient({ transport: Transport.REDIS, wire: 'nest', options: { url: REDIS_URL } }),
      ),
      output,
    };
  }

  if (kind === 'nats') {
    const output = await referenceServer('nats', NATS_URL!);

    return {
      client: track(
        createClient({ transport: Transport.NATS, wire: 'nest', options: { servers: NATS_URL } }),
      ),
      output,
    };
  }

  const output = await referenceServer('rmq', RMQ_URL!, queue);

  return {
    client: track(
      createClient({
        transport: Transport.RMQ,
        wire: 'nest',
        options: { urls: [RMQ_URL!], queue, queueOptions: { durable: true, autoDelete: true } },
      }),
    ),
    output,
  };
}

describe.skipIf(!NEST_DIR)('paced streams with a reference server', () => {
  for (const { kind, enabled } of kinds)
    describe.skipIf(!enabled)(kind, () => {
      test('breaking out of its stream sends it nothing; the client stays usable', async () => {
        const { client, output } = await start(kind);
        const taken: number[] = [];

        for await (const n of client.send<number>('stream', 50)) {
          taken.push(n);

          if (taken.length === 2) break;
        }

        expect(taken).toEqual([0, 1]);
        expect(await client.send('obj', { a: 1 })).toEqual({ echoed: { a: 1 } });
        // A slow reader still gets every item (the reference server doesn't pace).
        const all: number[] = [];

        for await (const n of client.send<number>('stream', 300)) {
          all.push(n);

          if (all.length % 10 === 0) await Bun.sleep(5);
        }

        expect(all).toEqual(Array.from({ length: 300 }, (_, i) => i));
        await Bun.sleep(100);
        expect(output.join('')).not.toMatch(/error/i);
      }, 30_000);
    });
});
