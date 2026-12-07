/**
 * Interop with real `@nestjs/microservices`, both ways, over TCP, Redis, NATS and RabbitMQ. Needs
 * Node and a directory where `@nestjs/common`, `/core`, `/microservices`, `reflect-metadata`,
 * `rxjs` and `ioredis` (plus `@nats-io/transport-node` for NATS, `amqplib` and
 * `amqp-connection-manager` for RabbitMQ) are installed:
 *
 *   npm i --prefix /tmp/nest @nestjs/common @nestjs/core @nestjs/microservices reflect-metadata rxjs ioredis @nats-io/transport-node amqplib amqp-connection-manager
 *   TEST_NEST_DIR=/tmp/nest bun test test/microservices-interop.test.ts
 *
 * The Redis cases also need TEST_REDIS_URL, the NATS cases TEST_NATS_URL, and the RabbitMQ
 * cases TEST_RMQ_URL.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { Controller, Module } from 'bunavel';
import {
  EventPattern,
  MessagePattern,
  NatsRecord,
  type NatsContext,
  RpcException,
  Transport,
  createClient,
  type ClientProxy,
} from 'bunavel/microservices';
import { Bunavel } from 'bunavel';
import { captureLogs, until } from './fixtures/microservices-helpers';

const NEST_DIR = process.env.TEST_NEST_DIR;
const REDIS_URL = process.env.TEST_REDIS_URL;
const NATS_URL = process.env.TEST_NATS_URL;
const RMQ_URL = process.env.TEST_RMQ_URL;
const fixtures = join(import.meta.dir, 'fixtures', 'nest-microservices');
const nodeEnv = { ...process.env, NODE_PATH: NEST_DIR ? join(NEST_DIR, 'node_modules') : '' };

const events: unknown[] = [];

@Controller()
class Mirror {
  @MessagePattern({ cmd: 'sum' })
  sum(data: number[]) {
    return data.reduce((a, b) => a + b, 0);
  }
  @MessagePattern('obj')
  obj(data: unknown) {
    return { echoed: data };
  }
  @MessagePattern('stream')
  async *stream(n: number) {
    for (let i = 0; i < n; i++) yield i;
  }
  @MessagePattern('fail')
  fail() {
    throw new RpcException({ code: 42, message: 'nope' });
  }
  @MessagePattern('failString')
  failString() {
    throw new RpcException('plain');
  }
  @MessagePattern('crash')
  crash() {
    throw new Error('secret');
  }
  @MessagePattern('unicode')
  unicode(s: string) {
    return `${s} ✓ 日本語 🚀`;
  }
  @MessagePattern('headers', { transport: Transport.NATS })
  headers(_: unknown, ctx: NatsContext) {
    return ctx.getHeaders()?.get('x-version') ?? null;
  }
  @EventPattern('ev')
  ev(data: unknown) {
    events.push(data);
  }
}
@Module({ controllers: [Mirror] })
class MirrorModule {}

/** What both sides must produce for the same calls (the Nest client's view). */
const expected = {
  sum: { ok: 10 },
  obj: { ok: { echoed: { a: [1, { b: null }] } } },
  stream: { ok: [0, 1, 2, 3] },
  fail: { err: { code: 42, message: 'nope' } },
  failString: { err: { status: 'error', message: 'plain' } },
  crash: { err: { status: 'error', message: 'Internal server error' } },
  unicode: { ok: 'héllo ✓ 日本語 🚀' },
  missing: { err: 'There is no matching message handler defined in the remote service.' },
  many: true,
};

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

type Kind = 'tcp' | 'redis' | 'nats' | 'rmq';

async function runNestClient(kind: Kind, target: string, queue = ''): Promise<unknown> {
  const child = Bun.spawn(['node', join(fixtures, 'client.cjs'), kind, target, queue], {
    env: nodeEnv,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`Nest client failed (${code}): ${err}`);
  const line = out.split('\n').find((l) => l.startsWith('RESULT '));
  return JSON.parse(line!.slice('RESULT '.length));
}

async function startNestServer(kind: Kind, target: string, queue = '') {
  const child = Bun.spawn(['node', join(fixtures, 'server.cjs'), kind, target, queue], {
    env: nodeEnv,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  cleanup.push(async () => {
    child.kill('SIGTERM');
    await child.exited;
  });
  const reader = child.stdout.getReader();
  let out = '';
  while (!out.includes('READY')) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`Nest server exited: ${await new Response(child.stderr).text()}`);
    out += new TextDecoder().decode(value);
  }
  // Keep draining stdout (events are printed there).
  const lines: string[] = [];
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      lines.push(...new TextDecoder().decode(value).split('\n'));
    }
  })();
  return lines;
}

/** The bunavel client making the same calls as the Nest client fixture. */
async function runBunavelClient(client: ClientProxy, kind?: 'nats') {
  const out: Record<string, unknown> = {};
  const settle = async (name: string, fn: () => Promise<unknown>) => {
    try {
      out[name] = { ok: await fn() };
    } catch (e) {
      out[name] = { err: e instanceof RpcException ? e.getError() : String(e) };
    }
  };
  await settle('sum', () => client.send({ cmd: 'sum' }, [1, 2, 3, 4]).toPromise());
  await settle('obj', () => client.send('obj', { a: [1, { b: null }] }).toPromise());
  await settle('stream', async () => {
    const items: unknown[] = [];
    for await (const i of client.send('stream', 4)) items.push(i);
    return items;
  });
  await settle('fail', () => client.send('fail', null).toPromise());
  await settle('failString', () => client.send('failString', null).toPromise());
  await settle('crash', () => client.send('crash', null).toPromise());
  await settle('unicode', () => client.send('unicode', 'héllo').toPromise());
  if (kind === 'nats')
    await settle('headers', () =>
      client.send('headers', new NatsRecord({}, { 'x-version': '7' })).toPromise(),
    );
  await settle('missing', () => client.send('missing', null).toPromise());
  const many = await Promise.all(
    Array.from({ length: 200 }, (_, i) => client.send<number>({ cmd: 'sum' }, [i, 1]).toPromise()),
  );
  out.many = many.every((v, i) => v === i + 1);
  await client.emit('ev', { hello: 'world' });
  return out;
}

const freePort = () => {
  const s = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  const port = s.port;
  s.stop(true);
  return port;
};

describe.skipIf(!NEST_DIR)('interop with @nestjs/microservices over TCP', () => {
  test('a Nest client calls a bunavel server', async () => {
    const app = await Bunavel.createMicroservice(MirrorModule, {
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
    });
    app.logger = captureLogs().logger;
    cleanup.push(() => app.close());
    await app.listen();
    events.length = 0;
    expect(await runNestClient('tcp', String(app.port))).toEqual(expected);
    await until(() => events.length === 1);
    expect(events).toEqual([{ hello: 'world' }]);
  });

  test('a bunavel client calls a Nest server', async () => {
    const port = freePort();
    const lines = await startNestServer('tcp', String(port));
    const client = createClient({ transport: Transport.TCP, options: { host: '127.0.0.1', port } });
    cleanup.push(() => client.close());
    expect(await runBunavelClient(client)).toEqual(expected);
    await until(() => lines.some((l) => l === 'EVENT {"hello":"world"}'));
  });
});

describe.skipIf(!NEST_DIR || !REDIS_URL)('interop with @nestjs/microservices over Redis', () => {
  test('a Nest client calls a bunavel server', async () => {
    const app = await Bunavel.createMicroservice(MirrorModule, {
      transport: Transport.REDIS,
      options: { url: REDIS_URL },
    });
    app.logger = captureLogs().logger;
    cleanup.push(() => app.close());
    await app.listen();
    events.length = 0;
    const result = (await runNestClient('redis', REDIS_URL!)) as Record<string, unknown>;
    // Over Redis, Nest's client times out on a pattern nobody serves rather than getting an answer.
    const { missing: _m, ...rest } = expected;
    expect({ ...result, missing: undefined }).toEqual({ ...rest, missing: undefined });
    await until(() => events.length === 1);
  });

  test('a bunavel client calls a Nest server', async () => {
    const lines = await startNestServer('redis', REDIS_URL!);
    const client = createClient({
      transport: Transport.REDIS,
      options: { url: REDIS_URL },
      timeout: 2000,
    });
    cleanup.push(() => client.close());
    const result = await runBunavelClient(client);
    const { missing: _m, ...rest } = expected;
    expect({ ...result, missing: undefined }).toEqual({ ...rest, missing: undefined });
    await until(() => lines.some((l) => l === 'EVENT {"hello":"world"}'));
  });
});

describe.skipIf(!NEST_DIR || !NATS_URL)('interop with @nestjs/microservices over NATS', () => {
  const noResponders =
    'Empty response. There are no subscribers listening to that message ("missing")';

  test('a Nest client calls a bunavel server', async () => {
    const app = await Bunavel.createMicroservice(MirrorModule, {
      transport: Transport.NATS,
      options: { servers: NATS_URL },
    });
    app.logger = captureLogs().logger;
    cleanup.push(() => app.close());
    await app.listen();
    events.length = 0;
    // Over NATS a pattern nobody subscribes to gets the server's "no responders" answer.
    expect(await runNestClient('nats', NATS_URL!)).toEqual({
      ...expected,
      headers: { ok: '7' },
      missing: { err: { message: noResponders, name: 'Error' } },
    });
    await until(() => events.length === 1);
    expect(events).toEqual([{ hello: 'world' }]);
  });

  test('a bunavel client calls a Nest server', async () => {
    const lines = await startNestServer('nats', NATS_URL!);
    const client = createClient({ transport: Transport.NATS, options: { servers: NATS_URL } });
    cleanup.push(() => client.close());
    expect(await runBunavelClient(client, 'nats')).toEqual({
      ...expected,
      headers: { ok: '7' },
      missing: { err: `RpcConnectionError: ${noResponders}` },
    });
    await until(() => lines.some((l) => l === 'EVENT {"hello":"world"}'));
  });
});

describe.skipIf(!NEST_DIR || !RMQ_URL)('interop with @nestjs/microservices over RabbitMQ', () => {
  const rmqOptions = (queue: string) => ({
    urls: [RMQ_URL!],
    queue,
    queueOptions: { durable: true, autoDelete: true },
  });
  const queue = () => `bunavel-interop-${crypto.randomUUID().slice(0, 8)}`;

  test('a Nest client calls a bunavel server', async () => {
    const q = queue();
    const app = await Bunavel.createMicroservice(MirrorModule, {
      transport: Transport.RMQ,
      options: rmqOptions(q),
    });
    app.logger = captureLogs().logger;
    cleanup.push(() => app.close());
    await app.listen();
    events.length = 0;
    expect(await runNestClient('rmq', RMQ_URL!, q)).toEqual(expected);
    await until(() => events.length === 1);
    expect(events).toEqual([{ hello: 'world' }]);
  });

  test('a bunavel client calls a Nest server', async () => {
    const q = queue();
    const lines = await startNestServer('rmq', RMQ_URL!, q);
    const client = createClient({ transport: Transport.RMQ, options: rmqOptions(q) });
    cleanup.push(() => client.close());
    expect(await runBunavelClient(client)).toEqual(expected);
    await until(() => lines.some((l) => l === 'EVENT {"hello":"world"}'));
  });
});
