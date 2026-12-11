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

interface Observer<T> {
  next(value: T): void;
  error(error: unknown): void;
  complete(): void;
}

/** The smallest Observable: what a handler may return without RxJS. */
class Observable<T> {
  constructor(private readonly produce: (observer: Observer<T>) => (() => void) | void) {}
  subscribe(observer: Observer<T>) {
    let closed = false;
    const guarded: Observer<T> = {
      next: (v) => !closed && observer.next(v),
      error: (e) => !closed && ((closed = true), observer.error(e)),
      complete: () => !closed && ((closed = true), observer.complete()),
    };
    const teardown = this.produce(guarded);

    return {
      unsubscribe: () => {
        closed = true;
        teardown?.();
      },
    };
  }
}

/** Subscriptions to the ticking Observable, and their teardowns. */
const ticks = { subscribed: 0, unsubscribed: 0 };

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
  @MessagePattern(p('counted'))
  async *counted(n: number) {
    life.started++;

    try {
      for (let i = 0; i < n; i++) {
        life.yielded++;
        yield i;
      }
    } finally {
      life.finished++;
    }
  }
  @MessagePattern(p('observable'))
  observable(mode: string) {
    return new Observable<number>((o) => {
      if (mode === 'sync') {
        o.next(1);
        o.next(2);
        o.next(3);
        o.complete();

        return;
      }

      let i = 0;
      const timer = setInterval(() => {
        i++;

        if (mode === 'fail' && i === 2) return o.error(new RpcException({ at: 2 }));

        o.next(i);

        if (i === 3) o.complete();
      }, 1);

      return () => clearInterval(timer);
    });
  }
  @MessagePattern(p('ticking'))
  ticking() {
    return new Observable<number>((o) => {
      ticks.subscribed++;
      let i = 0;
      const timer = setInterval(() => o.next(i++), 1);

      return () => {
        ticks.unsubscribed++;
        clearInterval(timer);
      };
    });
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

  // The client tells a server that paces the stream (it answered `flow: true`) to stop:
  // a ControlPacket `{ id, isDisposed: true }`, on the connection (TCP, in-process), a
  // control channel (Redis), subject (NATS) or the server's own queue (RabbitMQ).
  test('breaking out of a streamed reply stops the server’s generator', async () => {
    const { client } = await startOver(transport, StreamsModule, { drainTimeout: 100 });

    Object.assign(life, { started: 0, finished: 0, yielded: 0 });
    const c = client(3000);

    for await (const n of c.send<number>(p('endless'), null, { credit: 16 })) if (n === 2) break;

    await waitFor(() => life.finished === 1, 3000, 'the generator’s finally');
    // Held to its credit meanwhile: it didn't run on to the break's notice unbounded.
    expect(life.yielded).toBeLessThanOrEqual(16);
    expect(await c.send(p('echo'), 'still here')).toBe('still here');
  });

  test('a slow consumer holds back the server’s stream', async () => {
    const { client } = await startOver(transport, StreamsModule);

    Object.assign(life, { started: 0, finished: 0, yielded: 0 });
    // A timeout shorter than the consumer's pause: the server waits on the consumer, so the
    // request is not timed out meanwhile.
    const c = client(250);
    const seen: number[] = [];

    for await (const n of c.send<number>(p('counted'), 300, { credit: 16 })) {
      seen.push(n);

      if (seen.length === 3) {
        await Bun.sleep(600);
        // Paused while the consumer is behind: exactly its credit (16) went out.
        expect(life.yielded).toBe(16);
      }

      // Further on, never more than the credit ahead of what was read.
      expect(life.yielded).toBeLessThanOrEqual(seen.length + 16);
    }

    expect(seen).toEqual(Array.from({ length: 300 }, (_, i) => i));
    expect(life.finished).toBe(1);
  });

  test('a paced stream in flight still gets credit while the server drains', async () => {
    const { app, client } = await startOver(transport, StreamsModule, { drainTimeout: 5000 });
    const c = client(3000);
    const seen: number[] = [];
    let closing: Promise<void> | undefined;

    // Far longer than its credit: it needs grants while the server drains.
    for await (const n of c.send<number>(p('counted'), 200, { credit: 8 })) {
      seen.push(n);

      if (seen.length === 5) closing = app.close();

      if (seen.length % 20 === 0) await Bun.sleep(5);
    }

    expect(seen.length).toBe(200);
    await closing;
  });

  test('an Observable (subscribe()) return value is streamed, and unsubscribed on a break', async () => {
    const { client } = await startOver(transport, StreamsModule);
    const c = client(3000);

    expect(await collect(c.send(p('observable'), 'ok'))).toEqual([1, 2, 3, 'end']);
    expect(await collect(c.send(p('observable'), 'sync'))).toEqual([1, 2, 3, 'end']);
    expect(await collect(c.send(p('observable'), 'fail'))).toEqual([1, { rpc: { at: 2 } }]);
    // Awaited, the last emission.
    expect(await c.send(p('observable'), 'ok')).toBe(3);
    Object.assign(ticks, { subscribed: 0, unsubscribed: 0 });

    for await (const n of c.send<number>(p('ticking'), null)) if (n === 2) break;

    await waitFor(() => ticks.unsubscribed === 1, 3000, 'the teardown');
    expect(ticks.subscribed).toBe(1);
  });
});
