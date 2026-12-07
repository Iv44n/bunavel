// In-process edge cases: the event loop keeps turning, hybrid shutdown order, the
// AsyncLocalStorage context handlers run in, size limits and throwing loggers.
import { afterEach, describe, expect, test } from 'bun:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Bunavel, Controller, Get, Module, type Application } from 'bunavel';
import {
  ClientsModule,
  createClient,
  injectClient,
  MessagePattern,
  Transport,
  type ClientProxy,
  type MicroserviceApplication,
} from 'bunavel/microservices';
import { listenLocal } from './fixtures/listen';
import {
  captureLogs,
  closeAll,
  inProcessClient,
  startInProcess,
  startTcp,
  tcpClient,
} from './fixtures/microservices-helpers';

const apps: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  for (const app of apps.splice(0).reverse()) await app.close().catch(() => {});
  await closeAll();
});

const als = new AsyncLocalStorage<string>();
let flag = false;

@Controller()
class Edge {
  @MessagePattern('flag')
  flag() {
    return flag;
  }
  @MessagePattern('store')
  store() {
    return als.getStore() ?? null;
  }
  @MessagePattern('echo')
  echo(data: unknown) {
    return data;
  }
  @MessagePattern('big')
  big(n: number) {
    return 'x'.repeat(n);
  }
}
@Module({ controllers: [Edge] })
class EdgeModule {}

const outcome = async (fn: () => PromiseLike<unknown>) => {
  try {
    return { ok: await fn() };
  } catch (error) {
    return { error: (error as Error).name, message: (error as Error).message };
  }
};

describe('the event loop keeps turning', () => {
  test('a caller polling with back-to-back requests lets timers run', async () => {
    flag = false;
    const { bus } = await startInProcess(EdgeModule);
    const client = inProcessClient(bus);
    setTimeout(() => (flag = true), 30);
    const started = Date.now();
    let polls = 0;
    // Without turns of the event loop the timer never fires; give up rather than hang.
    while (!(await client.send<boolean>('flag', null)) && polls < 3_000_000) polls++;
    expect(flag).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test('large replies spend the budget sooner, so a timer is not held back by them', async () => {
    const { bus } = await startInProcess(EdgeModule);
    const client = inProcessClient(bus);
    const started = Date.now();
    const timer = { firedAt: -1 };
    setTimeout(() => (timer.firedAt = Date.now() - started), 20);
    // 300 KiB replies: counted by packets alone, ~1000 of them (well over 100 ms) would pass
    // before the event loop turned.
    while (timer.firedAt === -1 && Date.now() - started < 2000) {
      await client.send('big', 300 * 1024);
    }
    expect(timer.firedAt).toBeGreaterThanOrEqual(19);
    expect(timer.firedAt).toBeLessThan(80);
  });
});

describe('hybrid shutdown', () => {
  test('HTTP requests in flight at close() can still call the in-process service', async () => {
    @Controller('/checkout')
    class Checkout {
      private readonly orders = injectClient('ORDERS');
      @Get('/')
      async go() {
        await Bun.sleep(100);
        return { total: await this.orders.send('echo', 5) };
      }
    }
    @Module({
      imports: [
        EdgeModule,
        ClientsModule.register([
          { name: 'ORDERS', transport: Transport.IN_PROCESS, options: { name: 'hybrid-close' } },
        ]),
      ],
      controllers: [Checkout],
    })
    class AppModule {}
    const app: Application = await Bunavel.create(AppModule);
    apps.push(app);
    app.connectMicroservice({ transport: Transport.IN_PROCESS, options: { name: 'hybrid-close' } });
    await app.startAllMicroservices();
    const server = await listenLocal(app);
    const pending = fetch(`http://127.0.0.1:${server.port}/checkout`).then((r) => r.json());
    await Bun.sleep(30);
    await app.close();
    expect(await pending).toEqual({ total: 5 });
  });
});

describe('AsyncLocalStorage', () => {
  test('handlers run in the context listen() was called in, over TCP and in-process alike', async () => {
    const start = async <T>(fn: () => Promise<T>) => als.run('listen-ctx', fn);
    const tcp = await start(() => startTcp(EdgeModule));
    const local = await start(() => startInProcess(EdgeModule));
    const ask = (client: ClientProxy) =>
      Promise.all([
        client.send('store', null).toPromise(),
        als.run('caller', () => client.send('store', null).toPromise()),
      ]);
    const overTcp = await ask(tcpClient(tcp.port));
    expect(overTcp).toEqual(['listen-ctx', 'listen-ctx']);
    expect(await ask(inProcessClient(local.bus))).toEqual(overTcp);
  });

  test('loading the package inside a context does not pin handlers to it', async () => {
    const child = Bun.spawn(
      ['bun', `${import.meta.dir}/fixtures/microservices-in-process-als.ts`],
      {
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    expect(await child.exited).toBe(0);
    expect(await new Response(child.stdout).text()).toBe('null\n');
  });
});

describe('size limits', () => {
  async function pair(kind: 'TCP' | 'IN_PROCESS', maxBufferSize: number) {
    const bus = `size-${crypto.randomUUID()}`;
    const app: MicroserviceApplication = await Bunavel.createMicroservice(EdgeModule, {
      transport: kind,
      options:
        kind === 'TCP'
          ? { host: '127.0.0.1', port: 0, maxBufferSize }
          : { name: bus, maxBufferSize },
    } as Parameters<typeof Bunavel.createMicroservice>[1]);
    app.logger = captureLogs().logger;
    apps.push(app);
    await app.listen();
    const client = createClient({
      transport: kind,
      options:
        kind === 'TCP'
          ? { host: '127.0.0.1', port: app.port!, maxBufferSize }
          : { name: bus, maxBufferSize },
    } as Parameters<typeof createClient>[0]);
    apps.push(client);
    return client;
  }

  async function run(kind: 'TCP' | 'IN_PROCESS') {
    const client = await pair(kind, 1000);
    return {
      fits: await outcome(() => client.send('echo', 'x'.repeat(900))),
      bigRequest: await outcome(() => client.send('echo', 'x'.repeat(1000))),
      afterwards: await outcome(() => client.send('echo', 1)),
      bigReply: await outcome(() => client.send('big', 1000)),
    };
  }

  test('oversized requests and replies fail as they do over TCP', async () => {
    const overTcp = await run('TCP');
    expect(overTcp.bigRequest).toEqual({
      error: 'RpcConnectionError',
      message: 'Connection closed',
    });
    expect(overTcp.bigReply).toEqual({
      error: 'RpcConnectionError',
      message: 'Bad reply: Frame of 1077 characters exceeds 1000',
    });
    expect(await run('IN_PROCESS')).toEqual(overTcp);
  });

  test('the default limit is TCP’s 16Mi characters', async () => {
    const { bus } = await startInProcess(EdgeModule);
    const err = await outcome(() =>
      inProcessClient(bus).send('echo', 'x'.repeat(16 * 1024 * 1024)),
    );
    expect(err).toEqual({ error: 'RpcConnectionError', message: 'Connection closed' });
  });
});

describe('a throwing logger', () => {
  test('is contained, as over TCP: no uncaught exception, the server keeps serving', async () => {
    const { bus } = await startInProcess(EdgeModule, (app) => {
      app.logger = {
        warn() {},
        error(message) {
          if (message.includes('no-such')) throw new Error('logger sink failed');
        },
      };
    });
    const client = inProcessClient(bus);
    await client.emit('no-such', 1);
    await Bun.sleep(10);
    expect(await client.send('echo', 1)).toBe(1);
  });
});
