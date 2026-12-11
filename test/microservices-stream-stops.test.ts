// Streamed replies the server stops: a closed connection, shutdown, a client that stops
// reading, a request given up before its first item, an idle Observable; and pacing that
// survives lost credit. Over every transport the run can reach (see microservices-edge).
import { afterEach, describe, expect, test } from 'bun:test';
import { Controller, Module } from 'bunavel';
import {
  createClient,
  MessagePattern,
  RpcException,
  Transport,
  type MicroserviceApplication,
} from 'bunavel/microservices';
import { StreamFlow } from '../packages/microservices/src/server/stream-flows';
import { closeEdge, p, startOver, track, TRANSPORTS, waitFor } from './fixtures/microservices-edge';

afterEach(closeEdge);

const life = { yielded: 0, finished: 0, subscribed: 0, unsubscribed: 0 };
const reset = () =>
  Object.assign(life, { yielded: 0, finished: 0, subscribed: 0, unsubscribed: 0 });

@Controller()
class Stops {
  @MessagePattern(p('endless'))
  async *endless(delay: number) {
    try {
      if (delay) await Bun.sleep(delay);

      for (let i = 0; ; i++) {
        life.yielded++;
        yield i;
        await Bun.sleep(1);
      }
    } finally {
      life.finished++;
    }
  }
  @MessagePattern(p('slowly'))
  async *slowly() {
    try {
      for (let i = 0; ; i++) {
        life.yielded++;
        yield i;
        await Bun.sleep(300);
      }
    } finally {
      life.finished++;
    }
  }
  @MessagePattern(p('counted'))
  async *counted(n: number) {
    try {
      for (let i = 0; i < n; i++) {
        life.yielded++;
        yield i;
      }
    } finally {
      life.finished++;
    }
  }
  @MessagePattern(p('idle'))
  idle() {
    return {
      subscribe(o: { next(v: number): void }) {
        life.subscribed++;
        o.next(1);

        return () => void life.unsubscribed++;
      },
    };
  }
}
@Module({ controllers: [Stops] })
class StopsModule {}

/** The number of streams the server can still stop (its flows). */
const streams = (app: MicroserviceApplication) =>
  (app as unknown as { microservice: { server?: { streams: number } } }).microservice.server
    ?.streams ?? 0;

/** Read `count` items of an iterator, then leave it open. */
async function take(it: AsyncIterator<number>, count: number): Promise<number[]> {
  const out: number[] = [];

  for (let i = 0; i < count; i++) out.push((await it.next()).value as number);

  return out;
}

describe.each(TRANSPORTS)('%s', (transport) => {
  test.skipIf(transport !== 'TCP' && transport !== 'IN_PROCESS')(
    'a stream waiting for credit stops when its client’s connection closes',
    async () => {
      const { client } = await startOver(transport, StopsModule);

      reset();
      const c = client(3000);
      const it = c.send<number>(p('counted'), 1000, { credit: 4 })[Symbol.asyncIterator]();

      await take(it, 1);
      // The server sent its 4 and waits for credit: no reply is being written.
      await waitFor(() => life.yielded === 4);
      await Bun.sleep(20);
      await c.close();
      await waitFor(() => life.finished === 1, 3000, 'the generator’s finally');
      expect(life.yielded).toBe(4);
    },
  );

  test('close() stops a stream waiting for credit and tells its client', async () => {
    const { app, client } = await startOver(transport, StopsModule, { drainTimeout: 100 });

    reset();
    const it = client(5000).send<number>(p('counted'), 1000, { credit: 4 })[Symbol.asyncIterator]();

    await take(it, 1);
    await waitFor(() => life.yielded === 4);
    const started = performance.now();

    await app.close();
    expect(performance.now() - started).toBeLessThan(2000);
    expect(life.finished).toBe(1);
    // What was sent, then the reason.
    const rest: unknown[] = [];

    try {
      for (;;) {
        const step = await it.next();

        if (step.done) break;

        rest.push(step.value);
      }
    } catch (error) {
      rest.push(error instanceof RpcException ? error.getError() : (error as Error).name);
    }

    expect(rest).toEqual([
      1,
      2,
      3,
      { status: 'error', message: 'The remote service is shutting down' },
    ]);
  });

  test('a stream stopped while its source works on the next item sends that item no more', async () => {
    const { app, client } = await startOver(transport, StopsModule, { drainTimeout: 50 });

    reset();
    const it = client(5000).send<number>(p('slowly'), null)[Symbol.asyncIterator]();

    await take(it, 1);
    // The generator sleeps between items: close() stops it in between, and its next item
    // (made once the sleep ends) is not sent.
    await app.close();
    const rest: unknown[] = [];

    try {
      for (;;) {
        const step = await it.next();

        if (step.done) break;

        rest.push(step.value);
      }
    } catch (error) {
      rest.push((error as RpcException).getError());
    }

    expect(rest).toEqual([{ status: 'error', message: 'The remote service is shutting down' }]);
    expect(life).toMatchObject({ yielded: 2, finished: 1 });
  });

  test('a stream whose client stops reading is stopped after streamCreditTimeout, with an error', async () => {
    const { client } = await startOver(transport, StopsModule, {
      server: { streamCreditTimeout: 200 },
    });

    reset();
    const it = client(5000).send<number>(p('counted'), 1000, { credit: 4 })[Symbol.asyncIterator]();

    await take(it, 1);
    await waitFor(() => life.finished === 1, 3000, 'the generator’s finally');
    expect(life.yielded).toBe(4);
    const rest: unknown[] = [];

    try {
      for (;;) {
        const step = await it.next();

        if (step.done) break;

        rest.push(step.value);
      }
    } catch (error) {
      rest.push((error as RpcException).getError());
    }

    expect(rest).toEqual([
      1,
      2,
      3,
      { status: 'error', message: 'The stream was stopped: its client took no more of it' },
    ]);
  });

  test('a stream given up before its first item is stopped once it starts', async () => {
    const { client } = await startOver(transport, StopsModule, { drainTimeout: 100 });

    reset();
    const outcome = await (async () => {
      try {
        for await (const _ of client(100).send(p('endless'), 300, { credit: 8 }));
      } catch (error) {
        return (error as Error).name;
      }
    })();

    expect(outcome).toBe('RpcTimeoutError');
    // Its first item came after the client gave up: the client answers it with a cancel.
    await waitFor(() => life.finished === 1, 3000, 'the generator’s finally');
    expect(life.yielded).toBeLessThanOrEqual(8);
  });

  test('an Observable waiting for its next emission is unsubscribed on a break', async () => {
    const { client } = await startOver(transport, StopsModule);

    reset();

    for await (const _ of client(3000).send(p('idle'), null)) break;

    await waitFor(() => life.unsubscribed === 1, 3000, 'the teardown');
    expect(life.subscribed).toBe(1);
  });

  // Redis delivers a request to every server subscribed: each streams its reply.
  test.skipIf(transport !== 'REDIS')(
    'with two servers answering, the first is paced and the other stopped',
    async () => {
      const { client } = await startOver(transport, StopsModule);

      await startOver(transport, StopsModule);
      reset();
      let n = 0;

      for await (const _ of client(3000).send(p('counted'), 2000, { credit: 16 })) n++;

      await waitFor(() => life.finished === 2, 3000, 'both generators’ finally');
      // One whole stream, and what the other sent before it was told to stop.
      expect(n).toBeGreaterThanOrEqual(2000);
      expect(life.yielded).toBeLessThan(2 * 2000);
    },
  );

  test('streams that ended are forgotten', async () => {
    const { app, client } = await startOver(transport, StopsModule);
    const c = client(3000);

    for (let i = 0; i < 10; i++) {
      for await (const _ of c.send(p('counted'), 20, { credit: 4 }));

      for await (const n of c.send<number>(p('counted'), 20, { credit: 4 })) if (n === 2) break;

      await c.send(p('counted'), 5);
    }

    await waitFor(() => streams(app) === 0, 3000, 'no stream left');
  });
});

describe('StreamFlow', () => {
  const timeouts = { credit: 60_000, handshake: 60_000 };

  test('grants are totals: one repeated or late adds nothing', async () => {
    const flow = new StreamFlow(2, undefined, timeouts);

    expect([flow.take(), flow.take()]).toEqual([true, true]);
    const third = flow.take();

    expect(third).toBeInstanceOf(Promise);
    flow.grant(3);
    expect(await third).toBe(true);
    flow.grant(3);
    flow.grant(2);
    expect(flow.take()).toBeInstanceOf(Promise);
    flow.stop('cancelled');
  });

  test('without the client’s first ControlPacket, it goes on unpaced after the handshake wait', async () => {
    const flow = new StreamFlow(1, undefined, { credit: 60_000, handshake: 30 });

    expect(flow.take()).toBe(true);
    expect(await flow.take()).toBe(true);
    // Unpaced from then on.
    expect(flow.take()).toBe(true);
  });

  test('a handshake that comes after the fallback paces the stream again', async () => {
    const flow = new StreamFlow(1, undefined, { credit: 60_000, handshake: 30 });

    expect(flow.take()).toBe(true);
    expect(await flow.take()).toBe(true);
    expect(flow.take()).toBe(true);
    // 3 sent; the client allows 5 in all.
    flow.grant(5);
    expect([flow.take(), flow.take()]).toEqual([true, true]);
    const sixth = flow.take();

    expect(sixth).toBeInstanceOf(Promise);
    flow.stop('cancelled');
    expect(await sixth).toBe(false);
  });

  test('with it, the stream waits for credit up to the credit timeout, then stops', async () => {
    const flow = new StreamFlow(1, undefined, { credit: 30, handshake: 60_000 });

    flow.grant(1);
    expect(flow.take()).toBe(true);
    expect(await flow.take()).toBe(false);
    expect(flow.ended).toBe('timeout');
  });
});

describe('a client whose credit is lost', () => {
  test('sends its credit again while it waits, so the stream goes on', async () => {
    // A server that paces 4 items at a time and ignores the first grant it gets.
    const frame = (o: unknown) => {
      const json = JSON.stringify(o);

      return `${json.length}#${json}`;
    };

    const grants: number[] = [];
    const server = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: {
        data(socket, chunk) {
          const text = new TextDecoder().decode(chunk);

          for (const m of text.matchAll(/\d+#(\{.*?\})(?=\d+#|$)/g)) {
            const packet = JSON.parse(m[1]!) as { id: string; pattern?: string; credit?: number };

            if (packet.pattern) {
              let out = '';

              for (let i = 0; i < 4; i++)
                out += frame({ id: packet.id, response: i, ...(i === 0 ? { flow: true } : {}) });

              socket.write(out);
            } else if (packet.credit) {
              grants.push(packet.credit);

              // The handshake (4) and the grants (6, 8) are "lost": the resend of 8 is answered.
              if (packet.credit > 4 && grants.filter((g) => g === packet.credit).length === 2) {
                let out = '';

                for (let i = 4; i < packet.credit; i++)
                  out += frame({ id: packet.id, response: i });

                out += frame({ id: packet.id, isDisposed: true });
                socket.write(out);
              }
            }
          }
        },
      },
    });

    track({ close: async () => void server.stop(true) });
    const client = track(
      createClient({
        transport: Transport.TCP,
        // The fake server speaks the 'nest' wire's framing.
        wire: 'nest',
        options: { host: '127.0.0.1', port: server.port },
        timeout: 5000,
      }),
    );
    const got: number[] = [];

    for await (const n of client.send<number>('x', null, { credit: 4 })) got.push(n);

    expect(got).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(grants).toEqual([4, 6, 8, 8]);
  }, 10_000);
});
