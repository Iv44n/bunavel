// Pre-request hooks: headers (case, types, which source wins), cancellation and telemetry,
// on a transport of one's own.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Module, callSignal } from 'bunavel';
import {
  MessagePattern,
  Transport,
  createClient,
  type MessageDispatcher,
  type RpcContext,
  type ServerTransport,
  type WritePacket,
} from 'bunavel/microservices';
import {
  captureLogs,
  closeAll,
  inProcessClient,
  startInProcess,
  until,
} from './fixtures/microservices-helpers';
import { HandlersModule, log, step } from './fixtures/pre-request-hooks';

afterEach(closeAll);
afterEach(() => void (log.length = 0));

let dispatcher!: MessageDispatcher;
const strategy: ServerTransport = {
  name: 'PROBE',
  listen: async (d) => void (dispatcher = d),
  stopAccepting: async () => {},
  close: async () => {},
};

const dispatch = (
  packet: { pattern: string; data?: unknown; headers?: unknown },
  signal?: AbortSignal,
  context: () => object = () => ({}),
) => {
  const replies: WritePacket[] = [];

  dispatcher.dispatch(
    { id: '1', data: null, ...packet },
    context,
    (p) => void replies.push(p),
    undefined,
    signal,
  );

  return replies;
};

describe('pre-request hooks: headers', () => {
  @Controller()
  class Echo {
    @MessagePattern('header')
    header(name: string, _t: unknown, rpc: RpcContext) {
      return rpc.header(name) ?? null;
    }
  }
  @Module({ controllers: [Echo] })
  class EchoModule {}

  test('names match whatever their case', async () => {
    const { bus } = await startInProcess(EchoModule);
    const client = inProcessClient(bus);
    const headers = { 'X-Tenant': 'acme' };

    expect(await client.send('header', 'x-tenant', { headers })).toBe('acme');
    expect(await client.send('header', 'X-TENANT', { headers })).toBe('acme');
  });

  test('a client refuses headers that are not strings', async () => {
    const client = createClient({ transport: Transport.IN_PROCESS, options: { name: 'none' } });

    expect(() => client.send('x', null, { headers: { n: 1 as never } })).toThrow(
      'send(): header "n" must be a string, got number',
    );
    // emit() rejects, as it does for a transport's failures.
    await expect(
      client.emit('x', null, { headers: { b: Buffer.from('x') as never } }),
    ).rejects.toThrow('emit(): header "b" must be a string, got object');
    await client.close();
  });

  test("the transport's own headers win, any case; numbers and bytes read as text", async () => {
    const app = await Bunavel.createMicroservice(EchoModule, { strategy });

    await app.listen();

    try {
      const native = {
        'X-Tenant': 'broker',
        'x-retries': 3,
        'x-bytes': new TextEncoder().encode('raw'),
      };

      const ask = async (name: string) => {
        const replies = dispatch(
          { pattern: 'header', data: name, headers: { 'x-tenant': 'sender', 'x-only': 'packet' } },
          undefined,
          () => ({ getMessage: () => ({ headers: native }) }),
        );

        await until(() => replies.length > 0);

        return replies[0]!.response;
      };

      expect(await ask('x-tenant')).toBe('broker');
      expect(await ask('X-RETRIES')).toBe('3');
      expect(await ask('x-bytes')).toBe('raw');
      expect(await ask('x-only')).toBe('packet');
    } finally {
      await app.close();
    }
  });
});

describe('pre-request hooks: cancellation and telemetry', () => {
  test('hooks see ctx.signal and callSignal(); an aborted call stops before the next hook', async () => {
    const signals: Array<[boolean, boolean]> = [];
    const app = await Bunavel.createMicroservice(HandlersModule, { strategy });
    const logs = captureLogs();

    app.logger = logs.logger;
    app.registerPreRequestHook(
      async (ctx, next) => {
        signals.push([ctx.signal.aborted, callSignal() === ctx.signal]);
        await Bun.sleep(20);

        return next();
      },
      (_ctx, next) => {
        log.push('second hook');

        return next();
      },
    );
    await app.listen();

    try {
      const abort = new AbortController();
      const replies = dispatch({ pattern: 'who' }, abort.signal);

      abort.abort(new Error('cancelled by the client'));
      await until(() => signals.length > 0);
      await Bun.sleep(50);
      expect(signals).toEqual([[false, true]]);
      // The checkpoint before the second hook threw the abort's reason: nothing else ran,
      // and nobody is waiting for a reply any more.
      expect(log).toEqual([]);
      expect(replies).toEqual([]);
      // An abort isn't a bug: nothing logged as an unhandled error.
      expect(logs.errors).toEqual([]);

      // Not aborted: both hooks and the handler run.
      const ok = dispatch({ pattern: 'who' });

      await until(() => ok.length > 0);
      expect(ok[0]).toMatchObject({ response: { tenant: null } });
      expect(log).toEqual(['second hook', 'guard', 'interceptor', 'handler']);
    } finally {
      await app.close();
    }
  });

  test('hooks run inside the observed call: a span covers them', async () => {
    const app = await Bunavel.createMicroservice(HandlersModule, { strategy });
    const container = (
      app as unknown as {
        container: {
          instrumentation: {
            observe(o: {
              start(call: { name: string }): void;
              end(call: { name: string }): void;
            }): () => void;
          };
        };
      }
    ).container;
    const stop = container.instrumentation.observe({
      start: (call) => void log.push(`start ${call.name}`),
      end: (call) => void log.push(`end ${call.name}`),
    });

    app.registerPreRequestHook(step('hook'));
    await app.listen();

    try {
      const replies = dispatch({ pattern: 'who' });

      await until(() => log.includes('end who'));
      expect(replies[0]).toMatchObject({ response: { tenant: null } });
      expect(log).toEqual([
        'start who',
        'hook>',
        'guard',
        'interceptor',
        'handler',
        '<hook',
        'end who',
      ]);
    } finally {
      stop();
      await app.close();
    }
  });
});
