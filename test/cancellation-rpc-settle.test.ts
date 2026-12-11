/**
 * A message handler an interceptor's next({ signal }) aborted mid-run: the reply and the
 * settle (an ack or nack, as an internal error, so RMQ's nackOnInternalError takes it) go at
 * once, while the in-flight count (a drain) waits for the handler, at most drainTimeout,
 * after which it is released with a warning. An aborted event is logged as a warning.
 */
import { afterEach, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Module,
  UseInterceptors,
  type Interceptor,
  type InterceptorNext,
} from 'bunavel';
import {
  EventPattern,
  MessagePattern,
  type DispatchResult,
  type MessageDispatcher,
  type MicroserviceApplication,
  type RpcContext,
  type ServerTransport,
  type WritePacket,
} from 'bunavel/microservices';
import { captureLogs, until } from './fixtures/microservices-helpers';

class Deadline implements Interceptor<RpcContext> {
  intercept(_ctx: RpcContext, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(15) });
  }
}

class AlreadyAborted implements Interceptor<RpcContext> {
  intercept(_ctx: RpcContext, next: InterceptorNext) {
    return next({ signal: AbortSignal.abort() });
  }
}

const log: string[] = [];

@Controller()
class Handlers {
  @MessagePattern('slow')
  @UseInterceptors(Deadline)
  async slow() {
    await Bun.sleep(60);
    log.push('handler done');

    return 'late';
  }

  @MessagePattern('hung')
  @UseInterceptors(Deadline)
  async hung() {
    await Bun.sleep(400); // ignores the signal
    log.push('hung done');
  }

  @MessagePattern('aborted')
  @UseInterceptors(AlreadyAborted)
  aborted() {
    return 'never';
  }

  @EventPattern('slow-event')
  @UseInterceptors(Deadline)
  async slowEvent(_data: unknown, _t: unknown, rpc: RpcContext) {
    await Bun.sleep(30);
    rpc.throwIfAborted();
  }
}
@Module({ controllers: [Handlers] })
class HandlersModule {}

const apps: MicroserviceApplication[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function start(drainTimeout?: number) {
  let dispatcher!: MessageDispatcher;
  const strategy: ServerTransport = {
    name: 'PROBE',
    listen: async (d) => void (dispatcher = d),
    stopAccepting: async () => {},
    close: async () => {},
  };
  const app = await Bunavel.createMicroservice(HandlersModule, { strategy, drainTimeout });
  const logs = captureLogs();

  app.logger = logs.logger;
  await app.listen();

  const dispatch = (packet: object) => {
    const replies: WritePacket[] = [];
    const settled: DispatchResult[] = [];

    dispatcher.dispatch(
      packet,
      () => ({}),
      (p) => void replies.push(p),
      (result) => {
        log.push('settled');
        settled.push(result);
      },
    );

    return { replies, settled };
  };

  return { app, logs, dispatch };
}

test('reply and settle go at once; a drain waits for the abandoned handler', async () => {
  log.length = 0;
  const { app, logs, dispatch } = await start();
  const { replies, settled } = dispatch({ pattern: 'slow', id: '1', data: null });

  await until(() => replies.length > 0 && settled.length > 0);
  expect(replies[0]).toMatchObject({ err: { message: 'The call was aborted' } });
  expect(settled[0]).toMatchObject({ handled: true, internalError: true, rejected: false });
  expect(log).toEqual(['settled']);
  await app.close();
  expect(log).toEqual(['settled', 'handler done']);
  expect(logs.errors).toEqual([]);
});

test('a handler that ignores the abort is released after drainTimeout, with a warning', async () => {
  log.length = 0;
  const { app, logs, dispatch } = await start(40);

  apps.push(app);
  const { settled } = dispatch({ pattern: 'hung', id: '1', data: null });

  await until(() => settled.length > 0);
  const started = performance.now();

  await until(() => logs.warnings.length > 0);
  expect(performance.now() - started).toBeLessThan(200);
  expect(logs.warnings[0]).toContain('MESSAGE hung: work an abort left running is still going');
  expect(log).toEqual(['settled']); // released before the handler ended
});

test('an aborted event is an internal error, logged as a warning', async () => {
  const { app, logs, dispatch } = await start();

  apps.push(app);
  const { settled } = dispatch({ pattern: 'slow-event', data: null });

  await until(() => settled.length > 0);
  expect(settled[0]).toMatchObject({ handled: true, internalError: true, rejected: false });
  expect(logs.warnings).toEqual([
    'The slow-event event was aborted: TimeoutError: The operation timed out.',
  ]);
  expect(logs.errors).toEqual([]);
});

test('an already-aborted next() signal answers as an abort, not a logged internal error', async () => {
  const { app, logs, dispatch } = await start();

  apps.push(app);
  const { replies } = dispatch({ pattern: 'aborted', id: '1', data: null });

  await until(() => replies.length > 0);
  expect(replies[0]).toMatchObject({ err: { message: 'The call was aborted' } });
  expect(logs.errors).toEqual([]);
});
