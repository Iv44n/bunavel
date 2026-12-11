/**
 * The gRPC transport's server lifecycle: shutdown with calls in flight, cancels, errors in
 * the middle of a stream, request streams, and a port that is taken.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { RpcException, type ReplyStream } from 'bunavel/microservices';
import { until } from './fixtures/microservices-helpers';
import { closeOpened, errorOf, grpcError, grpcServer, within } from './fixtures/grpc-helpers';
import {
  LifeModule,
  lifeClient,
  lifeOptions,
  startLife,
  state,
  type Msg,
} from './fixtures/grpc-life';

afterEach(closeOpened);

describe('gRPC transport lifecycle', () => {
  test('a unary call in flight at close() gets its response', async () => {
    for (let i = 0; i < 3; i++) {
      const { app, url } = await startLife(3000);
      const { life } = lifeClient(url);

      await life.echo({ id: 0 });
      const calls = [life.slow({ id: 150 }).toPromise(), life.slow({ id: 60 }).toPromise()];

      await Bun.sleep(20);
      await app.close();
      expect(await Promise.all(calls)).toEqual([{ id: 150 }, { id: 60 }]);
    }
  });

  test('a streamed call in flight at close() finishes; new calls are refused', async () => {
    const { app, url } = await startLife();
    const { client, life } = lifeClient(url);

    expect(String(await errorOf(client.send('x', 1)))).toContain('getService');
    expect(String(await errorOf(client.emit('x', 1)))).toContain('getService');
    // Connected first, and the handler started, so the call is in flight when close() runs.
    await life.echo({ id: 0 });
    state.produced = 0;
    const stream = life.flood({ id: 30 }).toPromise();

    await until(() => state.produced > 0);
    await app.close();
    expect((await stream).id).toBe(29);
    expect((await grpcError(life.echo({ id: 1 }))).code).toBe(14);
  });

  test('a cancel aborts ctx.signal, and the drain stops waiting for the handler', async () => {
    const { app, url } = await startLife(3000);
    const { life } = lifeClient(url);

    state.waitAborted = false;

    for await (const m of life.wait({ id: 5000 })) if (m.id === 1) break;

    await until(() => state.waitAborted);
    // A handler that ignores the signal: closing doesn't wait out its sleep.
    state.holdDone = 0;

    for await (const m of life.hold({ id: 5000 })) if (m.id === 1) break;

    await Bun.sleep(50);
    // A unary handler whose call passed its deadline: not waited for either.
    expect((await grpcError(lifeClient(url, 50).life.slow({ id: 5000 }))).code).toBe(4);
    const started = performance.now();

    await app.close();
    expect(performance.now() - started).toBeLessThan(1500);
    expect(state.holdDone).toBe(0);
  });

  test('close() cancels a call still running once the drain gives up', async () => {
    const { app, url } = await startLife(200);
    const { life } = lifeClient(url);
    const reading = errorOf(
      (async () => {
        for await (const _ of life.hold({ id: 5000 }));
      })(),
    );

    await Bun.sleep(50);
    const started = performance.now();

    await app.close();
    const error = (await within(reading, 3000)) as RpcException;

    expect(error).toBeInstanceOf(RpcException);
    expect(performance.now() - started).toBeLessThan(2500);
  });

  test('an error in the middle of a stream, and a null response, end it with a status', async () => {
    const { url, logs } = await startLife();
    const { life } = lifeClient(url);

    const read = async (stream: ReplyStream<Msg>) => {
      const ids: unknown[] = [];
      const error = await errorOf(
        (async () => {
          for await (const m of stream) ids.push(m.id);
        })(),
      );

      return { ids, error: (error as RpcException | undefined)?.getError() };
    };

    expect(await read(life.midErr({ id: 1 }))).toEqual({
      ids: [1, 2],
      error: { code: 5, message: 'mid' },
    });
    expect(await read(life.midErr({ id: 2 }))).toEqual({
      ids: [1, 2],
      error: { code: 2, message: 'Internal server error' },
    });
    expect(await read(life.nullItem({}))).toEqual({
      ids: [1],
      error: { code: 13, message: 'The handler emitted a null response' },
    });
    expect(logs.errors.length).toBe(1);
  });

  test('request streams: a cancel shows in ctx.cancelled; a pass-through call answers once', async () => {
    const { url } = await startLife();
    const { client, life } = lifeClient(url);

    expect(await life.up([{ id: 1 }, { id: 2 }])).toEqual({ id: 2 });
    expect(state.upCancelled).toBe(false);
    const raw = client.getClientByServiceName<Record<string, Function>>('Life');

    state.upCancelled = undefined;
    const call = raw.Up!.call(raw, () => {});

    call.write({ id: 1 });
    await Bun.sleep(50);
    call.cancel();
    await until(() => state.upCancelled !== undefined);
    expect(state.upCancelled as boolean | undefined).toBe(true);
    expect(await life.rawUp([{ id: 1 }, { id: 2 }, { id: 3 }])).toEqual({ id: 3 });
  });

  test('a server that cannot bind leaves nothing behind', async () => {
    const { url } = await startLife();
    const taken = await grpcServer(LifeModule, lifeOptions({ url }));

    expect(String(await errorOf(taken.app.listen()))).toContain('could not bind');
    expect(() => (taken.app.transport as unknown as { unwrap(): unknown }).unwrap()).toThrow(
      'not listening',
    );
  });
});
