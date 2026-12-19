import { afterEach, describe, expect, test } from 'bun:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Controller, Module, UseGuards, type CanActivate } from 'bunavel';
import {
  createClient,
  EventPattern,
  InProcessContext,
  MessagePattern,
  RpcConnectionError,
  RpcContext,
  RpcException,
  RpcTimeoutError,
  Transport,
} from 'bunavel/microservices';
import { closeAll, inProcessClient, startInProcess, until } from './fixtures/microservices-helpers';

afterEach(closeAll);

const caught = async (p: PromiseLike<unknown>): Promise<unknown> => {
  try {
    await p;
  } catch (error) {
    return error;
  }

  throw new Error('expected a rejection');
};

const als = new AsyncLocalStorage<string>();
const events: unknown[] = [];
const seen: { data?: unknown; mutated?: unknown } = {};
const kept = { list: [1, 2] };
const streamState = { running: 0, finished: 0 };

class DenyFlagged implements CanActivate<RpcContext> {
  canActivate(ctx: RpcContext) {
    return !(ctx.data as { deny?: boolean } | null)?.deny;
  }
}

@Controller()
class Echo {
  @MessagePattern('echo')
  echo(data: unknown, ctx: InProcessContext, rpc: RpcContext) {
    return { data, bus: ctx.getBus(), pattern: ctx.getPattern(), kind: rpc.kind };
  }
  @MessagePattern('mutate')
  mutate(data: { list: number[] }) {
    data.list.push(99);
    seen.mutated = data;

    return data;
  }
  @MessagePattern('kept')
  kept() {
    return kept;
  }
  @MessagePattern('types')
  types() {
    return { date: new Date(0), skip: undefined, fn: () => 1, nan: Number.NaN };
  }
  @MessagePattern('bigint')
  bigint() {
    return 1n;
  }
  @MessagePattern('slow')
  async slow(ms: number) {
    await Bun.sleep(ms);

    return `slept ${ms}`;
  }
  @MessagePattern('stream')
  async *stream(n: number) {
    for (let i = 0; i < n; i++) yield i;
  }
  @MessagePattern('forever')
  async *forever() {
    streamState.running++;

    try {
      // Never waits on I/O: only the transport's yields let timers run.
      for (let i = 0; ; i++) yield 'x'.repeat(1024);
    } finally {
      streamState.finished++;
    }
  }
  @MessagePattern('rpc-error')
  rpcError(code: number) {
    throw new RpcException({ code });
  }
  @MessagePattern('crash')
  crash() {
    throw new Error('secret detail');
  }
  @UseGuards(DenyFlagged)
  @MessagePattern('guarded')
  guarded() {
    return 'allowed';
  }
  @MessagePattern('store')
  store() {
    return als.getStore() ?? null;
  }
  @MessagePattern('only-tcp', { transport: Transport.TCP })
  onlyTcp() {
    return 'tcp';
  }
  @EventPattern('event')
  event(data: unknown) {
    events.push(data);
  }
}
@Module({ controllers: [Echo] })
class EchoModule {}

describe('request–reply, events, streams', () => {
  test('replies, with the in-process context', async () => {
    const { bus } = await startInProcess(EchoModule);
    const client = inProcessClient(bus);

    expect(await client.send('echo', { a: 1 })).toEqual({
      data: { a: 1 },
      bus,
      pattern: 'echo',
      kind: 'message',
    });
    expect(client.connected).toBe(true);
  });

  test('events reach their handler; one with no handler is logged', async () => {
    events.length = 0;
    const { bus, logs } = await startInProcess(EchoModule);
    const client = inProcessClient(bus);

    await client.emit('event', { n: 1 });
    await client.emit('nobody', 1);
    await until(() => events.length === 1 && logs.errors.length === 1);
    expect(events).toEqual([{ n: 1 }]);
    expect(logs.errors[0]!.message).toContain('Event pattern: nobody');
  });

  test('streamed replies go through ReplyStream', async () => {
    const { bus } = await startInProcess(EchoModule);
    const client = inProcessClient(bus);
    const values: number[] = [];

    for await (const v of client.send<number>('stream', 3)) values.push(v);

    expect(values).toEqual([0, 1, 2]);
    expect(await client.send('stream', 3)).toBe(2);
  });

  test('handlers limited to another transport are not registered', async () => {
    const { bus } = await startInProcess(EchoModule);
    const err = await caught(inProcessClient(bus).send('only-tcp', null));

    expect((err as RpcException).getError()).toBe(
      'There is no matching message handler defined in the remote service.',
    );
  });

  test('a handler runs outside the caller’s AsyncLocalStorage context', async () => {
    const { bus } = await startInProcess(EchoModule);
    const client = inProcessClient(bus);

    expect(await als.run('caller', () => client.send('store', null))).toBeNull();
  });
});

describe('errors and pipeline', () => {
  test('RpcException, unknown errors and guards reply the standard error shapes', async () => {
    const { bus, logs } = await startInProcess(EchoModule);
    const client = inProcessClient(bus);
    const rpc = (await caught(client.send('rpc-error', 7))) as RpcException;

    expect(rpc).toBeInstanceOf(RpcException);
    expect(rpc.getError()).toEqual({ code: 7 });
    const crash = (await caught(client.send('crash', null))) as RpcException;

    expect(crash.getError()).toEqual({ status: 'error', message: 'Internal server error' });
    expect(logs.errors.some((e) => (e.error as Error).message === 'secret detail')).toBe(true);
    expect(await client.send('guarded', {})).toBe('allowed');
    const denied = (await caught(client.send('guarded', { deny: true }))) as RpcException;

    expect(denied.getError()).toEqual({ status: 'error', message: 'Forbidden resource' });
  });
});

describe('payload isolation', () => {
  test('the handler gets a copy; the caller’s object is untouched, and so is the reply', async () => {
    const { bus } = await startInProcess(EchoModule);
    const client = inProcessClient(bus);
    const mine = { list: [1] };
    const reply = await client.send<{ list: number[] }>('mutate', mine);

    expect(reply).toEqual({ list: [1, 99] });
    expect(mine).toEqual({ list: [1] });
    expect(reply).not.toBe(seen.mutated);
    const got = await client.send<{ list: number[] }>('kept', null);

    got.list.push(3);
    expect(kept.list).toEqual([1, 2]);
  });

  test('values travel as JSON, as over TCP', async () => {
    const { bus } = await startInProcess(EchoModule);
    const client = inProcessClient(bus);

    expect(await client.send('types', null)).toEqual({
      date: '1970-01-01T00:00:00.000Z',
      nan: null,
    });
    const echoed = await client.send<{ data: unknown }>('echo', { d: new Date(0), u: undefined });

    expect(echoed.data).toEqual({ d: '1970-01-01T00:00:00.000Z' });
  });

  test('what JSON can’t hold fails: a TypeError to send, Internal server error to reply', async () => {
    const { bus, logs } = await startInProcess(EchoModule);
    const client = inProcessClient(bus, 200);

    expect(await caught(client.send('echo', { n: 1n }))).toBeInstanceOf(TypeError);
    const cycle: Record<string, unknown> = {};

    cycle.self = cycle;
    expect(await caught(client.send('echo', cycle))).toBeInstanceOf(TypeError);
    await expect(client.emit('event', 1n)).rejects.toBeInstanceOf(TypeError);
    const reply = (await caught(client.send('bigint', null))) as RpcException;

    expect(reply.getError()).toEqual({ status: 'error', message: 'Internal server error' });
    expect(logs.errors[0]!.message).toBe('Could not reply to "bigint"');
  });
});

describe('buses', () => {
  test('apps on different buses stay apart; a bus takes one server', async () => {
    @Controller()
    class A {
      @MessagePattern('who')
      who() {
        return 'a';
      }
    }
    @Controller()
    class B {
      @MessagePattern('who')
      who() {
        return 'b';
      }
    }
    @Module({ controllers: [A] })
    class AModule {}
    @Module({ controllers: [B] })
    class BModule {}
    const a = await startInProcess(AModule);
    const b = await startInProcess(BModule);
    const [ra, rb] = await Promise.all([
      inProcessClient(a.bus).send('who', null),
      inProcessClient(b.bus).send('who', null),
    ]);

    expect([ra, rb]).toEqual(['a', 'b']);
    await expect(startInProcess(BModule, undefined, a.bus)).rejects.toThrow(
      `An in-process microservice is already listening on bus "${a.bus}"`,
    );
    expect(() => createClient({ transport: Transport.IN_PROCESS, options: { name: '' } })).toThrow(
      'name must be a non-empty string',
    );
  });

  test('before the server listens, the client fails clearly (as a refused TCP connection)', async () => {
    const client = inProcessClient('nobody-here');
    const err = await caught(client.send('echo', 1));

    expect(err).toBeInstanceOf(RpcConnectionError);
    expect((err as Error).message).toContain(
      'No in-process microservice is listening on bus "nobody-here"',
    );
    await expect(client.connect()).rejects.toBeInstanceOf(RpcConnectionError);
    await expect(client.emit('event', 1)).rejects.toBeInstanceOf(RpcConnectionError);
    // Once it listens, the same client connects on its next request.
    await startInProcess(EchoModule, undefined, 'nobody-here');
    expect(await client.send('stream', 1)).toBe(0);
  });

  test('the default bus is "default"', async () => {
    await startInProcess(EchoModule, undefined, 'default');
    const client = createClient({ transport: Transport.IN_PROCESS });

    try {
      expect(((await client.send('echo', 1)) as { bus: string }).bus).toBe('default');
    } finally {
      await client.close();
    }
  });
});

describe('timeouts and abort', () => {
  test('timeout rejects with RpcTimeoutError; an AbortSignal cancels', async () => {
    const { bus } = await startInProcess(EchoModule);
    const client = inProcessClient(bus);
    const late = await caught(client.send('slow', 200, { timeout: 20 }));

    expect(late).toBeInstanceOf(RpcTimeoutError);
    const ac = new AbortController();
    const pending = client.send('slow', 200, { signal: ac.signal }).toPromise();

    ac.abort(new Error('stop'));
    expect(((await caught(pending)) as Error).message).toBe('stop');
  });

  test('a stream that never waits still lets timers run; closing the client stops it', async () => {
    streamState.running = streamState.finished = 0;
    const { bus } = await startInProcess(EchoModule);
    const client = inProcessClient(bus);
    const err = await caught(client.send('forever', null, { signal: AbortSignal.timeout(50) }));

    expect((err as Error).name).toBe('TimeoutError');
    expect(streamState).toEqual({ running: 1, finished: 0 });
    await client.close();
    await until(() => streamState.finished === 1);
  });
});

describe('drain and close', () => {
  test('close() drains: in-flight replies arrive; new requests are turned away', async () => {
    const { app, bus } = await startInProcess(EchoModule);
    const client = inProcessClient(bus);
    const inFlight = client.send('slow', 50).toPromise();

    await Bun.sleep(5);
    const closing = app.close();

    await Bun.sleep(5);
    const refused = (await caught(client.send('echo', 1))) as RpcException;

    expect(refused.getError()).toEqual({
      status: 'error',
      message: 'The remote service is shutting down',
    });
    const fresh = await caught(inProcessClient(bus).send('echo', 1));

    expect(fresh).toBeInstanceOf(RpcConnectionError);
    expect(await inFlight).toBe('slept 50');
    await closing;
  });

  test('past drainTimeout the server closes and in-flight requests fail', async () => {
    const { app, bus } = await startInProcess(EchoModule, undefined, undefined, 20);
    const client = inProcessClient(bus);
    const inFlight = client.send('slow', 300).toPromise();

    await Bun.sleep(5);
    await app.close();
    const err = await caught(inFlight);

    expect(err).toBeInstanceOf(RpcConnectionError);
    expect((err as Error).message).toBe('Connection closed');
    expect(client.connected).toBe(false);
  });

  test('closing the client rejects its in-flight requests', async () => {
    const { bus } = await startInProcess(EchoModule);
    const client = inProcessClient(bus);
    const inFlight = client.send('slow', 100).toPromise();

    await Bun.sleep(5);
    await client.close();
    const err = await caught(inFlight);

    expect(err).toBeInstanceOf(RpcConnectionError);
    expect((err as Error).message).toBe('Client closed');
    // And it connects again on next use.
    expect(await client.send('stream', 2)).toBe(1);
  });
});

describe('process exit', () => {
  test('nothing keeps the process alive, even with server and client left open', async () => {
    const child = Bun.spawn(
      ['bun', `${import.meta.dir}/fixtures/microservices-in-process-exit.ts`],
      {
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const timer = setTimeout(() => child.kill(), 5000);
    const code = await child.exited;

    clearTimeout(timer);
    expect(await new Response(child.stdout).text()).toBe('REPLY 3\n');
    expect(code).toBe(0);
  });
});
