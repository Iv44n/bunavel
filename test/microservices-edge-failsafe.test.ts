// When what reports a failure fails too: a logger that throws, an error that throws when
// inspected, data JSON can't hold sent to a broker that isn't there, a broker URL that
// isn't one. The caller still gets a clear answer and the server still drains.
import { afterEach, describe, expect, test } from 'bun:test';
import { Controller, Module } from 'bunavel';
import { createClient, MessagePattern, Transport } from 'bunavel/microservices';
import {
  clientOptions,
  closeEdge,
  CORE_TRANSPORTS,
  freePort,
  outcome,
  p,
  startOver,
  track,
  TRANSPORTS,
  type TransportName,
} from './fixtures/microservices-edge';

afterEach(closeEdge);

const INTERNAL = { rpc: { status: 'error', message: 'Internal server error' } };

@Controller()
class Fragile {
  @MessagePattern(p('bigint'))
  bigint() {
    return 1n;
  }
  @MessagePattern(p('proxy'))
  proxy() {
    // Every way of inspecting it throws: instanceof, its prototype, its keys.
    throw new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error('getPrototypeOf trap');
        },
        get() {
          throw new Error('get trap');
        },
        ownKeys() {
          throw new Error('ownKeys trap');
        },
      },
    );
  }
  @MessagePattern(p('echo'))
  echo(data: unknown) {
    return data;
  }
}
@Module({ controllers: [Fragile] })
class FragileModule {}

describe.each(CORE_TRANSPORTS)('%s', (transport) => {
  test('a logger that throws doesn’t cost a reply that can’t be serialized', async () => {
    const { client } = await startOver(transport, FragileModule, {
      setup: (app) => {
        app.logger = {
          error: () => {
            throw new Error('logger down');
          },
          warn: () => {
            throw new Error('logger down');
          },
        };
      },
    });
    const c = client(2000);

    expect(await outcome(() => c.send(p('bigint'), null))).toEqual(INTERNAL);
    expect(await c.send(p('echo'), 'next')).toBe('next');
  });
});

describe.each(TRANSPORTS)('%s', (transport) => {
  test('an error whose every inspection throws is an Internal server error; close() doesn’t wait', async () => {
    const { app, client } = await startOver(transport, FragileModule, { drainTimeout: 60_000 });
    const c = client(2000);

    expect(await outcome(() => c.send(p('proxy'), null))).toEqual(INTERNAL);
    expect(await c.send(p('echo'), 'next')).toBe('next');
    const started = Date.now();

    await app.close();
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

const ALL: TransportName[] = ['TCP', 'IN_PROCESS', 'REDIS', 'NATS', 'RMQ'];

/** Options of a client of `name` whose server or broker isn't there. */
function unreachable(name: TransportName) {
  const port = freePort();

  switch (name) {
    case 'REDIS':
      return { transport: Transport.REDIS, options: { url: `redis://127.0.0.1:${port}` } };
    case 'NATS':
      return { transport: Transport.NATS, options: { servers: `nats://127.0.0.1:${port}` } };
    case 'RMQ':
      return {
        transport: Transport.RMQ,
        options: { urls: [`amqp://127.0.0.1:${port}`], queue: 'edge-unreachable' },
      };
    default:
      return clientOptions(name, { port, bus: `edge-none-${crypto.randomUUID()}` });
  }
}

describe('client input checked before connecting', () => {
  test.each(ALL)(
    '%s: data JSON can’t hold rejects with TypeError, the broker unreachable',
    async (name) => {
      const c = track(
        createClient({ ...unreachable(name), timeout: 500 } as Parameters<typeof createClient>[0]),
      );
      const cycle: Record<string, unknown> = {};

      cycle.self = cycle;
      const kinds = await Promise.all([
        outcome(() => c.send(p('echo'), 1n)),
        outcome(() => c.emit(p('echo'), cycle)),
      ]);

      for (const k of kinds) expect(k).toMatchObject({ error: 'TypeError' });
    },
  );

  test.each([
    ['RMQ', { transport: Transport.RMQ, options: { urls: ['not a url'], queue: 'edge-bad' } }],
    ['NATS', { transport: Transport.NATS, options: { servers: 'nats://bad host:4222' } }],
  ])('%s: a URL that isn’t one rejects with RpcConnectionError', async (_name, options) => {
    const c = track(
      createClient({ ...options, timeout: 2000 } as Parameters<typeof createClient>[0]),
    );

    expect(await outcome(() => c.send(p('echo'), 1))).toMatchObject({
      error: 'RpcConnectionError',
    });
  });
});
