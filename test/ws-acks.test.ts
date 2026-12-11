import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  CancelOnDisconnect,
  Injectable,
  Module,
  UseInterceptors,
  callSignal,
  inject,
  type Application,
  type Interceptor,
} from 'bunavel';
import { connectWs } from 'bunavel/testing';
import { SubscribeMessage, WebSocketGateway, type WsContext, type WsCtx } from 'bunavel/ws';
import { z } from 'zod';
import { listenLocal } from './fixtures/listen';

/** Settles once `fn` is true (polling), or fails after `ms`. */
async function until(fn: () => boolean, ms = 2000): Promise<void> {
  for (const end = Date.now() + ms; !fn(); await Bun.sleep(5))
    if (Date.now() > end) throw new Error('timed out waiting for condition');
}

const seen = {
  aborted: [] as unknown[],
  serviceSignal: undefined as AbortSignal | undefined,
  lateFinished: false,
  streamReturned: false,
  errors: [] as unknown[],
  nextRejected: undefined as unknown,
};

@Injectable()
class Slow {
  /** Waits on the current call's signal without being handed a context. */
  wait(): Promise<string> {
    const signal = callSignal()!;

    seen.serviceSignal = signal;

    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      setTimeout(() => resolve('finished'), 2000);
    });
  }
}

class Deadline implements Interceptor<WsContext> {
  intercept(_ctx: WsContext, next: (o?: { signal?: AbortSignal }) => Promise<unknown>) {
    return next({ signal: AbortSignal.timeout(20) });
  }
}

class Passthrough implements Interceptor<WsContext> {
  async intercept(_ctx: WsContext, next: () => Promise<unknown>) {
    try {
      return await next();
    } catch (error) {
      seen.nextRejected = error;
      throw error;
    }
  }
}

const Count = z.object({ n: z.number().int().min(0).max(100) });

@WebSocketGateway('/acks', { origin: '*' })
class AckGateway {
  private readonly slow = inject(Slow);

  @SubscribeMessage('echo')
  echo(ctx: WsCtx) {
    return ctx.data;
  }

  @SubscribeMessage('nothing')
  nothing() {}

  @SubscribeMessage('later')
  async later(ctx: WsCtx) {
    await Bun.sleep(5);

    return { later: ctx.data };
  }

  @SubscribeMessage('count', Count)
  async *count(ctx: WsCtx<typeof Count>) {
    for (let i = 1; i <= ctx.data.n; i++) yield i;
  }

  @SubscribeMessage('broken-stream')
  async *brokenStream() {
    yield 'first';
    throw new Error('stream failed');
  }

  @SubscribeMessage('endless')
  async *endless(ctx: WsCtx) {
    try {
      for (let i = 0; ; i++) {
        ctx.throwIfAborted();
        yield i;
        await Bun.sleep(2);
      }
    } finally {
      seen.streamReturned = true;
    }
  }

  @SubscribeMessage('wait')
  async wait(ctx: WsCtx) {
    try {
      return await this.slow.wait();
    } catch (error) {
      seen.aborted.push(error);
      expect(ctx.aborted).toBe(true);
      throw error;
    }
  }

  @SubscribeMessage('ignore-abort')
  async ignoreAbort() {
    await Bun.sleep(60);
    seen.lateFinished = true;

    return 'late';
  }

  @SubscribeMessage('deadline')
  @UseInterceptors(Deadline)
  async deadline(ctx: WsCtx) {
    // The attempt's signal (next({ signal }) runs the handler in one): read it here.
    const signal = ctx.signal;

    await new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    );
  }

  @SubscribeMessage('cancel-on-close')
  @CancelOnDisconnect()
  @UseInterceptors(Passthrough)
  async cancelOnClose() {
    await Bun.sleep(5000);
  }
}

@Module({ providers: [AckGateway, Slow] })
class AppModule {}

let app: Application;
let base: URL;
const originalError = console.error;

beforeAll(async () => {
  console.error = (...args: unknown[]) => seen.errors.push(args);
  app = await Bunavel.create(AppModule);
  base = (await listenLocal(app)).url;
});
afterAll(async () => {
  console.error = originalError;
  await app.close();
});

describe('acknowledgements', () => {
  test('a reply carries the id the client sent; without one it is the old { event, data }', async () => {
    const ws = await connectWs(new URL('/acks', base));

    ws.send('echo', { a: 1 }, 42);
    expect(await ws.next()).toEqual({ event: 'echo', data: { a: 1 }, id: 42 });
    ws.send('echo', 'plain');
    expect(await ws.next()).toEqual({ event: 'echo', data: 'plain' });
    ws.send('later', 1, 'abc');
    expect(await ws.next()).toEqual({ event: 'later', data: { later: 1 }, id: 'abc' });
    await ws.close();
  });

  test('a handler returning nothing acks only when asked (an id)', async () => {
    const ws = await connectWs(new URL('/acks', base));

    ws.send('nothing');
    ws.send('nothing', undefined, 1);
    expect(await ws.next()).toEqual({ event: 'nothing', id: 1 });
    expect(ws.messages).toHaveLength(1);
    await ws.close();
  });

  test('replies to concurrent requests are matched by id', async () => {
    const ws = await connectWs(new URL('/acks', base));
    const replies = await Promise.all([
      ws.request('later', 'a'),
      ws.request('echo', 'b'),
      ws.request('later', 'c'),
    ]);

    expect(replies).toEqual([{ later: 'a' }, 'b', { later: 'c' }]);
    await ws.close();
  });

  test('ids must be strings or finite numbers', async () => {
    const ws = await connectWs(new URL('/acks', base));

    ws.raw.send(JSON.stringify({ event: 'echo', id: { no: 1 } }));
    expect(await ws.next()).toMatchObject({ event: 'exception', data: { status: 'error' } });
    ws.send('missing', undefined, 9);
    expect(await ws.next()).toEqual({
      event: 'exception',
      data: { status: 'error', message: 'Unknown event "missing"' },
      id: 9,
    });
    await ws.close();
  });

  test('validation errors carry the id', async () => {
    const ws = await connectWs(new URL('/acks', base));

    ws.send('count', { n: -1 }, 3);
    expect(await ws.next()).toMatchObject({
      event: 'exception',
      id: 3,
      data: { status: 'error', message: 'Validation failed', issues: [{ path: 'n' }] },
    });
    await ws.close();
  });
});

describe('streamed replies', () => {
  test('an async iterable sends one message per item, then an end marker', async () => {
    const ws = await connectWs(new URL('/acks', base));
    const items: number[] = [];

    for await (const n of ws.stream<number>('count', { n: 3 })) items.push(n);

    expect(items).toEqual([1, 2, 3]);
    expect(ws.messages).toEqual([
      { event: 'count', data: 1, id: 't0' },
      { event: 'count', data: 2, id: 't0' },
      { event: 'count', data: 3, id: 't0' },
      { event: 'count', id: 't0', done: true },
    ]);
    await ws.close();
  });

  test('an error midway ends the stream with an exception carrying the id', async () => {
    const ws = await connectWs(new URL('/acks', base));
    const items: unknown[] = [];
    const error = await (async () => {
      for await (const item of ws.stream('broken-stream')) items.push(item);
    })().catch((e: unknown) => e);

    expect(items).toEqual(['first']);
    expect((error as Error).message).toBe('Internal server error');
    await ws.close();
  });

  test('closing the connection stops a stream (its finally runs)', async () => {
    const ws = await connectWs(new URL('/acks', base));

    ws.send('endless', undefined, 1);
    await ws.next('endless');
    await ws.close();
    await until(() => seen.streamReturned);
  });
});

describe('cancellation', () => {
  test('closing the socket aborts a running handler, reaching services through callSignal()', async () => {
    const ws = await connectWs(new URL('/acks', base));

    ws.send('wait', undefined, 1);
    await until(() => seen.serviceSignal !== undefined);
    await ws.close();
    await until(() => seen.aborted.length === 1);
    const reason = seen.aborted[0] as DOMException;

    expect(reason.name).toBe('AbortError');
    expect(reason.message).toMatch(/WebSocket connection closed/);
    expect(seen.serviceSignal!.aborted).toBe(true);
  });

  test('a late result after the close is dropped, and nothing is logged', async () => {
    const errors = seen.errors.length;
    const ws = await connectWs(new URL('/acks', base));

    ws.send('ignore-abort', undefined, 1);
    await Bun.sleep(5);
    await ws.close();
    await until(() => seen.lateFinished);
    await Bun.sleep(10);
    expect(ws.messages).toEqual([]);
    expect(seen.errors.length).toBe(errors);
  });

  test("an interceptor's next({ signal }) aborts the handler and answers 'aborted'", async () => {
    const ws = await connectWs(new URL('/acks', base));

    ws.send('deadline', undefined, 5);
    expect(await ws.next()).toEqual({
      event: 'exception',
      data: { status: 'error', message: 'The call was aborted' },
      id: 5,
    });
    await ws.close();
  });

  test('@CancelOnDisconnect() makes the outermost next() reject when the socket closes', async () => {
    const errors = seen.errors.length;
    const ws = await connectWs(new URL('/acks', base));

    ws.send('cancel-on-close', undefined, 1);
    await Bun.sleep(10);
    await ws.close();
    // Long before the handler's 5 s sleep ends.
    await until(() => seen.nextRejected !== undefined, 1000);
    expect((seen.nextRejected as DOMException).name).toBe('AbortError');
    expect(seen.errors.length).toBe(errors);
  });
});
