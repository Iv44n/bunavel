/**
 * The gRPC transport's client side: deadlines, backpressure both ways, connection state,
 * and the client through ClientsModule and health checks.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, type Application } from 'bunavel';
import { HealthCheckService, HealthModule, microserviceCheck } from 'bunavel/health';
import {
  ClientsModule,
  RpcConnectionError,
  Transport,
  injectClient,
  type ClientGrpc,
} from 'bunavel/microservices';
import { until } from './fixtures/microservices-helpers';
import { closeOpened, errorOf, grpcError, track, within } from './fixtures/grpc-helpers';
import { lifeClient, lifeOptions, startLife, state, type Life } from './fixtures/grpc-life';

afterEach(closeOpened);

describe('gRPC client', () => {
  test('deadlines: the client timeout, 0 for none, and a per-call deadline', async () => {
    const { url } = await startLife();
    const timed = lifeClient(url, 20).life;

    expect((await grpcError(timed.slow({ id: 200 }))).code).toBe(4);
    expect(await timed.slow({ id: 60 }, undefined, { deadline: Date.now() + 2000 })).toEqual({
      id: 60,
    });
    expect(await lifeClient(url, 0).life.slow({ id: 60 })).toEqual({ id: 60 });
  });

  test('a slow reader pauses the server stream (client side)', async () => {
    const { url } = await startLife();
    const { life } = lifeClient(url);

    state.produced = 0;
    let read = 0;

    for await (const _ of life.flood({ id: 100_000 })) {
      if (++read === 5) {
        await Bun.sleep(300);
        break;
      }
    }

    // The reader held 5: the server got only as far as the buffers on the way allow.
    expect(state.produced).toBeLessThan(2000);
    // Breaking out cancelled the call: the handler's stream was closed.
    state.floodClosed = 0;

    for await (const m of life.flood({ id: 100_000 })) if (m.id === 3) break;

    await until(() => state.floodClosed === 1);
  });

  test('a slow reader reads a long stream to its end (paused, then resumed)', async () => {
    const { url } = await startLife();
    const { life } = lifeClient(url);
    let read = 0;

    for await (const _ of life.flood({ id: 300 })) {
      read++;

      if (read % 20 === 0) await Bun.sleep(5);
    }

    expect(read).toBe(300);
  });

  test('a client that stops reading pauses the handler (server side)', async () => {
    const { url } = await startLife();
    const { client } = lifeClient(url);
    const raw = client.getClientByServiceName<Record<string, Function>>('Life');

    state.produced = 0;
    const call = raw.Flood!.call(raw, { id: 100_000 });
    let read = 0;

    call.on('data', () => ++read === 10 && call.pause());
    call.on('error', () => {});
    await Bun.sleep(300);
    expect(state.produced).toBeLessThan(2000);
    call.cancel();
  });

  test('a lagging handler holds back a client sending a request stream', async () => {
    const { url } = await startLife();
    const { life } = lifeClient(url);

    state.lagRead = 0;
    let sent = 0;

    async function* requests() {
      for (let i = 0; i < 100_000; i++) {
        sent++;
        yield { id: i, data: Buffer.alloc(1024) };
      }
    }

    const answer = life.lag(requests()).toPromise();

    await Bun.sleep(150);
    // The handler stopped reading at 10: the server's read-ahead and the client both wait.
    expect(sent).toBeLessThan(5000);
    expect(await answer).toEqual({ id: 11 });
  });

  test('client state: connected, connect() within the timeout, calls after close()', async () => {
    const { app, url } = await startLife();
    const { client, life } = lifeClient(url);

    await client.connect();
    expect(client.connected).toBe(true);
    await app.close();
    await until(() => !client.connected, 3000);
    // Nothing listens there now: connect() gives up at the client's timeout.
    const timed = lifeClient(url, 300).client;
    const started = performance.now();

    expect(await errorOf(timed.connect())).toBeInstanceOf(RpcConnectionError);
    expect(performance.now() - started).toBeLessThan(1500);
    // close() gives up a connect() in progress.
    const pending = errorOf(lifeClient(url).client.connect());

    await client.close();
    expect(await errorOf(life.echo({ id: 1 }))).toBeInstanceOf(RpcConnectionError);
    expect(client.connected).toBe(false);
    await closeOpened();
    expect(await within(pending, 2000)).toBeInstanceOf(RpcConnectionError);
  });
  test('ClientsModule, injectClient<ClientGrpc>() and microserviceCheck', async () => {
    const { url } = await startLife();

    class Gateway {
      readonly heroes = injectClient<ClientGrpc>('HERO').getService<Life>('Life');
    }
    @Module({
      imports: [
        ClientsModule.register([
          { name: 'HERO', transport: Transport.GRPC, options: lifeOptions({ url }) },
        ]),
        HealthModule.forRoot({ path: null, logger: false, details: true }),
      ],
      providers: [Gateway],
    })
    class AppModule {}
    const app: Application = await Bunavel.create(AppModule);

    track(app);
    await app.init();
    expect(await app.get(Gateway).heroes.echo({ id: 1 })).toEqual({ id: 1 });
    const result = await app.get(HealthCheckService).check([
      microserviceCheck({ client: 'HERO' }),
      microserviceCheck({
        name: 'gone',
        transport: Transport.GRPC,
        options: lifeOptions({ url: '127.0.0.1:1' }),
        timeout: 500,
      }),
    ]);

    expect(Object.keys(result.info ?? {})).toEqual(['microservice:HERO']);
    expect(Object.keys(result.error ?? {})).toEqual(['gone']);
  });
});
