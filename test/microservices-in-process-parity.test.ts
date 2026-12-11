// The same handlers and calls over TCP and in-process must give identical results, so that
// swapping a transport changes nothing a caller can see.
import { afterEach, expect, test } from 'bun:test';
import {
  Catch,
  Controller,
  Module,
  NotFoundException,
  UseFilters,
  UseGuards,
  UseInterceptors,
  type CanActivate,
  type ExceptionFilter,
  type Interceptor,
} from 'bunavel';
import {
  EventPattern,
  MessagePattern,
  RpcException,
  type ClientProxy,
  type RpcContext,
} from 'bunavel/microservices';
import { z } from 'zod';
import {
  closeAll,
  inProcessClient,
  startInProcess,
  startTcp,
  tcpClient,
  until,
} from './fixtures/microservices-helpers';

afterEach(closeAll);

class Teapot extends Error {}

@Catch(Teapot)
class TeapotFilter implements ExceptionFilter<unknown, RpcContext> {
  catch() {
    return { filtered: 'teapot' };
  }
}

class Wrap implements Interceptor<RpcContext> {
  async intercept(_ctx: RpcContext, next: () => Promise<unknown>) {
    return { wrapped: await next() };
  }
}

class Deny implements CanActivate<RpcContext> {
  canActivate(ctx: RpcContext) {
    return ctx.data !== 'deny';
  }
}

const events: unknown[] = [];

@Controller()
class Suite {
  @MessagePattern('echo')
  echo(data: unknown) {
    return data;
  }
  @MessagePattern({ cmd: 'sum', role: 'math' })
  sum(data: number[]) {
    return data.reduce((a, b) => a + b, 0);
  }
  @MessagePattern('mutate')
  mutate(data: { list: number[] }) {
    data.list.push(1);

    return data.list.length;
  }
  @MessagePattern('nothing')
  nothing() {}
  @MessagePattern('stream')
  async *stream(n: number) {
    for (let i = 0; i < n; i++) yield { i };
  }
  @MessagePattern('stream-fail')
  async *streamFail() {
    yield 1;
    throw new RpcException('midway');
  }
  @MessagePattern('rpc-object')
  rpcObject() {
    throw new RpcException({ code: 42, detail: 'x' });
  }
  @MessagePattern('rpc-string')
  rpcString() {
    throw new RpcException('nope');
  }
  @MessagePattern('crash')
  crash() {
    throw new Error('hidden');
  }
  @MessagePattern('http')
  http() {
    throw new NotFoundException('no such user');
  }
  @UseGuards(Deny)
  @MessagePattern('guarded')
  guarded() {
    return 'in';
  }
  @MessagePattern('validated', { schema: z.object({ n: z.number() }) })
  validated(data: { n: number }) {
    return data.n * 2;
  }
  @UseFilters(TeapotFilter)
  @MessagePattern('filtered')
  filtered() {
    throw new Teapot();
  }
  @UseInterceptors(Wrap)
  @MessagePattern('intercepted')
  intercepted() {
    return 'value';
  }
  @MessagePattern('bigint')
  bigint() {
    return 1n;
  }
  @MessagePattern('slow')
  async slow(ms: number) {
    await Bun.sleep(ms);

    return ms;
  }
  @EventPattern('event')
  event(data: unknown) {
    events.push(data);
  }
}
@Module({ controllers: [Suite] })
class SuiteModule {}

/** A reply, or what it failed with, as plain data to compare. */
async function outcome(fn: () => PromiseLike<unknown>): Promise<unknown> {
  try {
    return { ok: await fn() };
  } catch (error) {
    if (error instanceof RpcException) return { rpc: error.getError() };

    const e = error as Error;

    return { error: e.name, message: e.message };
  }
}

async function collect(stream: AsyncIterable<unknown>): Promise<unknown[]> {
  const out: unknown[] = [];

  try {
    for await (const v of stream) out.push(v);
  } catch (error) {
    out.push({ thrown: error instanceof RpcException ? error.getError() : String(error) });
  }

  return out;
}

async function run(
  client: ClientProxy,
  logs: { errors: Array<{ message: string }> },
): Promise<Record<string, unknown>> {
  const mine = { list: [0] };
  const cycle: Record<string, unknown> = {};

  cycle.self = cycle;
  const results: Record<string, unknown> = {
    echo: await outcome(() => client.send('echo', { a: [1, 'b'], d: new Date(0), u: undefined })),
    objectPattern: await outcome(() => client.send({ role: 'math', cmd: 'sum' }, [1, 2, 3])),
    mutate: await outcome(() => client.send('mutate', mine)),
    callerUntouched: mine,
    nothing: await outcome(() => client.send('nothing', null)),
    stream: await collect(client.send('stream', 3)),
    streamLast: await outcome(() => client.send('stream', 2)),
    streamEmpty: await collect(client.send('stream', 0)),
    streamFail: await collect(client.send('stream-fail', null)),
    rpcObject: await outcome(() => client.send('rpc-object', null)),
    rpcString: await outcome(() => client.send('rpc-string', null)),
    crash: await outcome(() => client.send('crash', null)),
    http: await outcome(() => client.send('http', null)),
    guardedIn: await outcome(() => client.send('guarded', 'ok')),
    guardedOut: await outcome(() => client.send('guarded', 'deny')),
    validated: await outcome(() => client.send('validated', { n: 2 })),
    invalid: await outcome(() => client.send('validated', { n: 'x' })),
    filtered: await outcome(() => client.send('filtered', null)),
    intercepted: await outcome(() => client.send('intercepted', null)),
    noHandler: await outcome(() => client.send('missing', null)),
    bigintRequest: await outcome(() => client.send('echo', 1n)),
    cycleRequest: await outcome(() => client.send('echo', cycle)),
    bigintEvent: await outcome(() => client.emit('event', 1n)),
    bigintReply: await outcome(() => client.send('bigint', null)),
    timeout: await outcome(() => client.send('slow', 100, { timeout: 10 })),
    abort: await outcome(() =>
      client.send('slow', 100, { signal: AbortSignal.abort(new Error('aborted')) }),
    ),
  };

  events.length = 0;
  await client.emit('event', { e: 1 });
  await client.emit('no-such-event', 1);
  await until(() => events.length === 1 && logs.errors.some((e) => e.message.includes('no-such')));
  results.events = [...events];
  results.loggedNoHandler = logs.errors.find((e) => e.message.includes('no-such'))?.message;

  return results;
}

/** Drain, then close past drainTimeout, then a client closing with a request in flight. */
async function lifecycle(
  start: (drainTimeout: number) => Promise<{
    close(): Promise<void>;
    client: () => ClientProxy;
  }>,
): Promise<unknown> {
  const a = await start(10_000);
  const c1 = a.client();
  const drained = outcome(() => c1.send('slow', 40));

  await Bun.sleep(10);
  const closing = a.close();

  await Bun.sleep(5);
  const refused = await outcome(() => c1.send('echo', 1));

  await closing;

  const b = await start(20);
  const c2 = b.client();
  const cut = outcome(() => c2.send('slow', 300));

  await Bun.sleep(10);
  await b.close();

  const c = await start(10_000);
  const c3 = c.client();
  const abandoned = outcome(() => c3.send('slow', 100));

  await Bun.sleep(10);
  await c3.close();

  return { drained: await drained, refused, cut: await cut, abandoned: await abandoned };
}

test('TCP and in-process give identical results for the same handlers', async () => {
  const tcp = await startTcp(SuiteModule);
  const local = await startInProcess(SuiteModule);
  const overTcp = await run(tcpClient(tcp.port), tcp.logs);
  const inProcess = await run(inProcessClient(local.bus), local.logs);

  expect(inProcess).toEqual(overTcp);
  // A few spot checks, so the comparison can't pass by both being wrong the same way.
  expect(overTcp.echo).toEqual({ ok: { a: [1, 'b'], d: '1970-01-01T00:00:00.000Z' } });
  expect(overTcp.callerUntouched).toEqual({ list: [0] });
  expect(overTcp.http).toEqual({
    rpc: { status: 'error', statusCode: 404, message: 'no such user' },
  });
  expect((overTcp.bigintRequest as { error: string }).error).toBe('TypeError');
});

test('drain and close behave identically over TCP and in-process', async () => {
  const overTcp = await lifecycle(async (drainTimeout) => {
    const { app, port } = await startTcp(SuiteModule, undefined, 0, drainTimeout);

    return { close: () => app.close(), client: () => tcpClient(port) };
  });
  const inProcess = await lifecycle(async (drainTimeout) => {
    const { app, bus } = await startInProcess(SuiteModule, undefined, undefined, drainTimeout);

    return { close: () => app.close(), client: () => inProcessClient(bus) };
  });

  expect(inProcess).toEqual(overTcp);
});
