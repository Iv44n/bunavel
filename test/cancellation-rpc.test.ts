/**
 * Cooperative cancellation on message handlers: one signal per call (the transport's cancel
 * or deadline, a stopped stream, an interceptor's next({ signal }), a @Timeout), checkpoints
 * at the pipeline's stages and at the services it reaches, and what an interceptor sees of a
 * streamed reply.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  CancelOnDisconnect,
  callSignal,
  Controller,
  Injectable,
  inject,
  Module,
  UseInterceptors,
  type Interceptor,
  type InterceptorNext,
} from 'bunavel';
import {
  MessagePattern,
  type MessageDispatcher,
  type MicroserviceApplication,
  type RpcContext,
  type ServerTransport,
  type WritePacket,
} from 'bunavel/microservices';
import { ResilienceModule, Timeout } from 'bunavel/resilience';
import {
  captureLogs,
  closeAll,
  inProcessClient,
  startInProcess,
  until,
} from './fixtures/microservices-helpers';

class Deadline implements Interceptor<RpcContext> {
  intercept(_ctx: RpcContext, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(20) });
  }
}

let starts = 0;

class CountStarts implements Interceptor<RpcContext> {
  intercept(_ctx: RpcContext, next: InterceptorNext) {
    starts++;

    return next();
  }
}

const timing: string[] = [];

class LogTiming implements Interceptor<RpcContext> {
  async intercept(_ctx: RpcContext, next: InterceptorNext) {
    const started = performance.now();

    try {
      return await next();
    } finally {
      timing.push(performance.now() - started < 40 ? 'short' : 'long');
    }
  }
}

@Injectable()
class Store {
  readonly written: string[] = [];
  @Timeout('5s')
  async write(value: string, ms = 0) {
    if (ms) await Bun.sleep(ms);

    this.written.push(value);
  }
}

const seen: { signal?: AbortSignal; service?: AbortSignal; finished?: boolean } = {};

@Controller()
class Handlers {
  private readonly store = inject(Store);

  @MessagePattern('two-writes')
  @UseInterceptors(Deadline)
  async twoWrites(_data: unknown, _t: unknown, rpc: RpcContext) {
    seen.signal = rpc.signal;
    await this.store.write('a', 40);
    await this.store.write('b');

    return 'done';
  }

  @MessagePattern('wait')
  async wait(_data: unknown, _t: unknown, rpc: RpcContext) {
    seen.signal = rpc.signal;
    seen.service = callSignal();
    await Bun.sleep(40);
    await this.store.write('after cancel');
    seen.finished = true;

    return 'late';
  }

  @MessagePattern('logged')
  @UseInterceptors(LogTiming)
  @CancelOnDisconnect()
  async logged() {
    await Bun.sleep(80);

    return 'late';
  }

  @MessagePattern('logged-default')
  @UseInterceptors(LogTiming)
  async loggedDefault() {
    await Bun.sleep(80);

    return 'late';
  }

  @MessagePattern('ticks')
  @UseInterceptors(CountStarts)
  async *ticks(_data: unknown, _t: unknown, rpc: RpcContext) {
    seen.signal = rpc.signal;
    seen.finished = false;

    try {
      for (let i = 0; ; i++) {
        yield i;
        await Bun.sleep(2);
      }
    } finally {
      seen.finished = true;
    }
  }
}
@Module({
  imports: [ResilienceModule.forRoot({ logger: false })],
  controllers: [Handlers],
  providers: [Store],
})
class HandlersModule {}

let dispatcher: MessageDispatcher;
let app: MicroserviceApplication;
const logs = captureLogs();
const strategy: ServerTransport = {
  name: 'PROBE',
  listen: async (d) => void (dispatcher = d),
  stopAccepting: async () => {},
  close: async () => {},
};

beforeAll(async () => {
  app = await Bunavel.createMicroservice(HandlersModule, { strategy });
  app.logger = logs.logger;
  await app.listen();
});
afterAll(async () => {
  await app.close();
  await closeAll();
});

function dispatch(pattern: string, signal?: AbortSignal) {
  const replies: WritePacket[] = [];

  dispatcher.dispatch(
    { pattern, id: '1', data: null },
    () => ({}),
    (p) => void replies.push(p),
    undefined,
    signal,
  );

  return replies;
}

describe('message handlers', () => {
  test('a timeout interceptor answers at once; the next write never happens', async () => {
    const store = app.get(Store);

    store.written.length = 0;
    const replies = dispatch('two-writes');

    await until(() => replies.length > 0);
    expect(replies[0]).toMatchObject({
      err: { message: 'The call was aborted' },
      isDisposed: true,
    });
    expect(seen.signal!.aborted).toBe(true);
    await Bun.sleep(60);
    expect(store.written).toEqual(['a']);
    expect(replies).toHaveLength(1);
    expect(logs.errors).toEqual([]);
  });

  test("the transport's cancel aborts ctx.signal and services' callSignal(); no reply is sent", async () => {
    const store = app.get(Store);

    store.written.length = 0;
    seen.finished = false;
    const cancel = new AbortController();
    const replies = dispatch('wait', cancel.signal);

    await Bun.sleep(10);
    expect(seen.service).toBe(seen.signal);
    cancel.abort(new Error('The client cancelled the call'));
    expect(seen.signal!.aborted).toBe(true);
    await Bun.sleep(60);
    expect(seen.finished).toBe(false); // stopped at the write's checkpoint
    expect(store.written).toEqual([]);
    expect(replies).toEqual([]);
    expect(logs.errors).toEqual([]);
  });
});

describe('cancelOnDisconnect', () => {
  test('a cancel rejects the outermost next() at once only when the handler opts in', async () => {
    timing.length = 0;
    const cancel = new AbortController();

    dispatch('logged', cancel.signal);
    await Bun.sleep(10);
    cancel.abort(new Error('The client cancelled the call'));
    await Bun.sleep(5);
    expect(timing).toEqual(['short']);

    timing.length = 0;
    const other = new AbortController();

    dispatch('logged-default', other.signal);
    await Bun.sleep(10);
    other.abort(new Error('The client cancelled the call'));
    await Bun.sleep(5);
    expect(timing).toEqual([]);
    await Bun.sleep(100);
    expect(timing).toEqual(['long']);
    expect(logs.errors).toEqual([]);
  });
});

describe('streamed replies', () => {
  test('an interceptor sees the start only; a cancel stops the generator and aborts ctx.signal', async () => {
    const { bus } = await startInProcess(HandlersModule);

    starts = 0;
    const client = inProcessClient(bus, 5000);
    const it = client.send<number>('ticks', null, { credit: 2 })[Symbol.asyncIterator]();

    for (let i = 0; i < 10; i++) expect((await it.next()).value).toBe(i);

    await it.return?.();
    await until(() => seen.finished === true);
    expect(starts).toBe(1);
    expect(seen.signal!.aborted).toBe(true);
    expect((seen.signal!.reason as DOMException).name).toBe('AbortError');
  });
});
