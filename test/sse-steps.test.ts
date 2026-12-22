import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import type { Server } from 'bun';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  Sse,
  callSignal,
  sse,
  type Application,
  type Ctx,
} from 'bunavel';
import { listenLocal } from './fixtures/listen';

const log: string[] = [];
let gate = Promise.withResolvers<void>();
let produced = 0;
let client = new AbortController();

const BIG = 'x'.repeat(64 * 1024);
const FLOOD = 2000;

const iterable = (next: () => unknown): AsyncIterable<unknown> => ({
  [Symbol.asyncIterator]: () => ({
    next: next as () => Promise<IteratorResult<unknown>>,
    return: async () => {
      log.push('returned');

      return { done: true, value: undefined };
    },
  }),
});

@Controller('/steps')
class StepsController {
  @Sse('/gated', { keepAlive: false })
  async *gated() {
    for (let i = 0; i < 3; i++) {
      await gate.promise;
      gate = Promise.withResolvers();
      yield i;
    }
  }

  @Sse('/call', { keepAlive: 10 })
  async *call(ctx: Ctx<'/call'>) {
    const inCall = () => callSignal() === ctx.signal;

    try {
      yield inCall();
      yield inCall();
      await Bun.sleep(35);
      yield inCall();
      yield inCall();
      yield { event: 'a\nb' };
    } finally {
      log.push(`finally in call: ${inCall()}`);
    }
  }

  @Sse('/steady', { keepAlive: 300 })
  async *steady() {
    for (let i = 0; i < 8; i++) {
      await Bun.sleep(60);
      yield i;
    }

    await Bun.sleep(450);
    yield 'end';
  }

  @Sse('/flood', { keepAlive: 5 })
  async *flood() {
    try {
      for (; produced < FLOOD; produced++) yield `${produced} ${BIG}`;
    } finally {
      log.push('flood closed');
    }
  }

  @Get('/throwing')
  throwing(ctx: Ctx<'/throwing'>) {
    let n = 0;
    const source = iterable(() => {
      if (++n === 3) throw new Error('next() threw');

      return Promise.resolve({ done: false, value: n });
    });

    return sse(ctx, source, {}, (e) => log.push((e as Error).message));
  }

  @Get('/bad-result')
  badResult(ctx: Ctx<'/bad-result'>) {
    let n = 0;
    const source = iterable(async () => (++n === 3 ? null : { done: false, value: n }));

    return sse(ctx, source, {}, (e) => log.push((e as Error).name));
  }

  @Get('/leaving')
  leaving(ctx: Ctx<'/leaving'>) {
    let n = 0;
    const leave = { toJSON: () => (client.abort(), 'left') };
    const source = iterable(async () => {
      log.push(`step ${++n}`);

      return { done: false, value: n === 2 ? leave : n };
    });

    return sse(ctx, source);
  }
}

@Module({ controllers: [StepsController] })
class StepsModule {}

let app: Application;
let server: Server<unknown>;
let unhandled: unknown[] = [];

beforeAll(async () => {
  app = await Bunavel.create(StepsModule);
  app.onUnhandledError = (error) => unhandled.push(error);
  server = await listenLocal(app);
});

afterAll(() => app.close());

beforeEach(() => {
  log.length = 0;
  unhandled = [];
});

const live = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);

async function until(check: () => boolean, ms = 2000) {
  const end = Date.now() + ms;

  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out; log: ${JSON.stringify(log)}`);

    await Bun.sleep(5);
  }
}

test('each event reaches the client as it is yielded', async () => {
  const reader = (await live('/steps/gated')).body!.getReader();
  const decoder = new TextDecoder();
  let seen = '';

  for (let i = 0; i < 3; i++) {
    const text = `data: ${i}\n\n`;

    expect(seen).not.toContain(text);
    gate.resolve();

    while (!seen.includes(text)) seen += decoder.decode((await reader.read()).value);
  }

  expect((await reader.read()).done).toBe(true);
  expect(seen).toBe(':\n\ndata: 0\n\ndata: 1\n\ndata: 2\n\n');
});

test('every step of the source runs in the call, its finally included', async () => {
  const text = await (await live('/steps/call')).text();

  expect(text.replaceAll(': keep-alive\n\n', '')).toBe(`:\n\n${'data: true\n\n'.repeat(4)}`);
  expect(text).toContain('data: true\n\n: keep-alive\n\n');
  await until(() => log.length > 0);
  expect(log).toEqual(['finally in call: true']);
  expect(unhandled).toHaveLength(1);
  expect((unhandled[0] as Error).message).toContain('line breaks');
});

test('events put the keep-alive off; it is sent once the stream goes quiet', async () => {
  const text = await (await live('/steps/steady')).text();
  const events = Array.from({ length: 8 }, (_, i) => `data: ${i}\n\n`).join('');

  expect(text).toBe(`:\n\n${events}: keep-alive\n\ndata: end\n\n`);
});

test('a client that stops reading stops the source; leaving then closes it', async () => {
  produced = 0;
  const socket = await Bun.connect({
    hostname: server.hostname!,
    port: server.port!,
    socket: {
      open(s) {
        s.write('GET /steps/flood HTTP/1.1\r\nHost: localhost\r\n\r\n');
        s.pause();
      },
      data() {},
    },
  });
  let last = -1;

  await until(() => {
    const still = produced > 0 && produced === last;

    last = produced;

    return still;
  });
  await Bun.sleep(50);
  expect(produced).toBe(last);
  expect(produced).toBeLessThan(FLOOD);
  expect(log).toEqual([]);
  socket.terminate();
  await until(() => log.includes('flood closed'));
  expect(produced).toBeLessThan(FLOOD);
});

test('a slow client still gets every event, in order', async () => {
  produced = 0;
  let i = 0;
  let rest = '';
  const decoder = new TextDecoder();

  for await (const chunk of (await live('/steps/flood')).body!) {
    if (i % 200 === 0) await Bun.sleep(5);

    const frames = (rest + decoder.decode(chunk)).split('\n\n');

    rest = frames.pop()!;

    for (const frame of frames)
      if (!frame.startsWith(':')) expect(frame.slice(0, 20)).toStartWith(`data: ${i++} x`);
  }

  expect(i).toBe(FLOOD);
  expect(log).toEqual(['flood closed']);
}, 20_000);

test('a next() that throws ends the stream and is reported', async () => {
  expect(await (await live('/steps/throwing')).text()).toBe(':\n\ndata: 1\n\ndata: 2\n\n');
  await until(() => log.length > 1);
  expect(log).toEqual(['next() threw', 'returned']);
});

test("so does a result that isn't an object", async () => {
  expect(await (await live('/steps/bad-result')).text()).toBe(':\n\ndata: 1\n\ndata: 2\n\n');
  await until(() => log.length > 1);
  expect(log).toEqual(['TypeError', 'returned']);
});

test('an abort while an event is framed ends the stream without another step', async () => {
  client = new AbortController();
  const res = await app.handle('/steps/leaving', { signal: client.signal });

  expect(await res.text()).toBe(':\n\ndata: 1\n\ndata: "left"\n\n');
  await until(() => log.includes('returned'));
  await Bun.sleep(5);
  expect(log).toEqual(['step 1', 'step 2', 'returned']);
});

test('a write that fails after such an abort is reported, not left unhandled', async () => {
  const Stream = globalThis.ReadableStream;
  let pull!: (controller: unknown) => Promise<void>;

  globalThis.ReadableStream = function (source: { pull: typeof pull }) {
    pull = source.pull;

    return new Stream(source as object);
  } as unknown as typeof Stream;
  const aborter = new AbortController();
  const source = iterable(async () => ({
    done: false,
    value: { toJSON: () => (aborter.abort(), 'left') },
  }));
  const ctx = {
    req: new Request('http://localhost/'),
    server: { timeout() {} },
    _status: 0,
    signal: aborter.signal,
  };

  try {
    sse(ctx as unknown as Ctx, source, {}, (e) => log.push((e as Error).message));
  } finally {
    globalThis.ReadableStream = Stream;
  }

  await pull({
    write: (text: string) => (text === ':\n\n' ? 3 : Promise.reject(new Error('write failed'))),
    close() {},
  });
  await until(() => log.length > 1);
  expect(log.toSorted()).toEqual(['returned', 'write failed']);
});
