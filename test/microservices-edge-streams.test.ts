// Streamed replies at their edges, over every transport: failures at each position, empty
// and silent streams, consumers that leave early, and what the server's generator sees.
import { afterEach, describe, expect, test } from 'bun:test';
import { Controller, Module } from 'bunavel';
import { MessagePattern, RpcException, RpcTimeoutError } from 'bunavel/microservices';
import {
  closeEdge,
  collect,
  outcome,
  p,
  startOver,
  TRANSPORTS,
  waitFor,
} from './fixtures/microservices-edge';

afterEach(closeEdge);

/** What the server's generators went through, by name. */
const life = { started: 0, finished: 0, yielded: 0 };
let release: () => void = () => {};

@Controller()
class Streams {
  @MessagePattern(p('fail-at'))
  async *failAt(at: number) {
    for (let i = 0; i < 3; i++) {
      if (i === at) throw new RpcException({ failedAt: i });
      yield i;
    }
    if (at === 3) throw new RpcException({ failedAt: 'after-last' });
  }
  @MessagePattern(p('empty'))
  async *empty() {}
  @MessagePattern(p('silent'))
  async *silent() {
    await new Promise<void>((resolve) => (release = resolve));
    yield 'late';
  }
  @MessagePattern(p('endless'))
  async *endless() {
    life.started++;
    try {
      for (let i = 0; ; i++) {
        life.yielded++;
        yield i;
        // Over the event loop, so a closed connection is noticed between items.
        await Bun.sleep(1);
      }
    } finally {
      life.finished++;
    }
  }
  @MessagePattern(p('huge'))
  async *huge() {
    for (let i = 0; i < 100_000; i++) yield i;
  }
  @MessagePattern(p('echo'))
  echo(data: unknown) {
    return data;
  }
}
@Module({ controllers: [Streams] })
class StreamsModule {}

describe.each(TRANSPORTS)('%s', (transport) => {
  test('a failure before the first, at the middle and after the last item', async () => {
    const { client } = await startOver(transport, StreamsModule);
    const c = client(3000);
    const results = [];
    for (const at of [0, 1, 3]) results.push(await collect(c.send(p('fail-at'), at)));
    expect(results).toEqual([
      [{ rpc: { failedAt: 0 } }],
      [0, { rpc: { failedAt: 1 } }],
      [0, 1, 2, { rpc: { failedAt: 'after-last' } }],
    ]);
    // Awaited, the failure wins over the values before it.
    expect(await outcome(() => c.send(p('fail-at'), 1))).toEqual({ rpc: { failedAt: 1 } });
  });

  test('an empty stream ends at once; awaited it is undefined', async () => {
    const { client } = await startOver(transport, StreamsModule);
    const c = client(3000);
    expect(await collect(c.send(p('empty'), null))).toEqual(['end']);
    expect(await outcome(() => c.send(p('empty'), null))).toEqual({ ok: undefined });
  });

  test('a stream that never yields times out like any request', async () => {
    const { client } = await startOver(transport, StreamsModule, { drainTimeout: 50 });
    const error = await client(50)
      .send(p('silent'), null)
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(error).toBeInstanceOf(RpcTimeoutError);
    release();
  });

  test('breaking out of a 100,000-item stream: the consumer gets what it took, the client stays usable', async () => {
    // The server streams on after the break (see the todo below): close() needn't wait for it.
    const { client } = await startOver(transport, StreamsModule, { drainTimeout: 100 });
    const c = client(10_000);
    const taken: number[] = [];
    for await (const n of c.send<number>(p('huge'), null)) {
      taken.push(n);
      if (taken.length === 5) break;
    }
    expect(taken).toEqual([0, 1, 2, 3, 4]);
    expect(await c.send(p('echo'), 'still here')).toBe('still here');
  });

  // A dropped connection is the only stop signal a server gets (the wire protocol has no
  // cancel packet), so this holds where closing the client drops the server's connection:
  // not over a broker (Redis, NATS, RabbitMQ), where the server never sees the client's.
  test.skipIf(transport !== 'TCP' && transport !== 'IN_PROCESS')(
    'closing the client mid-stream stops the server’s generator (its finally runs)',
    async () => {
      const { client } = await startOver(transport, StreamsModule);
      const c = client(3000);
      Object.assign(life, { started: 0, finished: 0, yielded: 0 });
      const seen: number[] = [];
      const consumed = (async () => {
        try {
          for await (const n of c.send<number>(p('endless'), null)) seen.push(n);
        } catch (error) {
          return error;
        }
      })();
      await waitFor(() => seen.length >= 3);
      await c.close();
      expect(((await consumed) as Error).message).toBe('Client closed');
      await waitFor(() => life.finished === 1, 3000, 'the generator’s finally');
    },
  );

  // DEFERRED (design): breaking out of `for await` only forgets the request on the client.
  // Nothing tells the server, so its generator streams on (to replies nobody reads) until
  // the connection closes, or for ever over Redis, where nothing does. The wire protocol has no
  // cancel packet; an extension (e.g. `{ id, isDisposed: true }` sent by the
  // client, or a dedicated cancel frame) would let the server call `it.return()`.
  test.todo('breaking out of a streamed reply stops the server’s generator', async () => {
    const { client } = await startOver(transport, StreamsModule, { drainTimeout: 100 });
    Object.assign(life, { started: 0, finished: 0, yielded: 0 });
    for await (const n of client(3000).send<number>(p('endless'), null)) if (n === 2) break;
    await waitFor(() => life.finished === 1, 1000, 'the generator’s finally');
  });
});

// DEFERRED (design): no backpressure from a slow consumer to the server. The TCP client
// reads its socket eagerly and a ReplyStream queues every value it is not yet asked for, so
// a server streaming 20,000 10 KB items ran to the end (200 MB queued, RSS +236 MB) while
// the consumer had read 50. The server's own backpressure only sees the socket. A fix needs a
// per-request credit (the client asking for more) since one connection carries many requests.
test.todo('a slow consumer holds back the server’s stream');

// DEFERRED (gap): an Observable a handler returns is not streamed: only async iterables
// are, and replies an Observable as the JSON of the object (`{}` for RxJS).
test.todo('an Observable (subscribe()) return value is streamed');
