import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { BunRequest, Server } from 'bun';
import { z } from 'zod';
import {
  Bunavel,
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  Module,
  Sse,
  UseGuards,
  UseInterceptors,
  formatSse,
  sse,
  type Application,
  type CanActivate,
  type ConfiguresMiddleware,
  type Context,
  type Ctx,
  type Interceptor,
  type MiddlewareConsumer,
  type Next,
} from 'bunavel';
import { listenLocal } from './fixtures/listen';

const log: string[] = [];

class DenyGuard implements CanActivate {
  canActivate(ctx: Context) {
    if (ctx.headers.get('x-allow') !== 'yes') throw new ForbiddenException('nope');

    return true;
  }
}

/** Wraps whatever iterable the handler returns: interceptors see the source, not a Response. */
@Injectable()
class Upper implements Interceptor {
  async intercept(_ctx: Context, next: () => Promise<unknown>) {
    const source = (await next()) as AsyncIterable<string>;

    return (async function* () {
      for await (const s of source) yield s.toUpperCase();
    })();
  }
}

const Query = z.object({ n: z.coerce.number().int().min(1).max(5) });

@Controller('/sse')
class EventsController {
  @Sse('/basic')
  async *basic() {
    yield 'hello';
    yield 'two\nlines';
    yield { id: 1, name: 'json' }; // no `data` key: the object is the data
    yield { data: { ok: true }, event: 'status', id: 7 };
    yield { data: 'x', type: 'custom-event', retry: 5000, comment: 'note' };
    yield undefined; // skipped
  }

  @Sse('/count', { query: Query, retry: 2000 })
  async *count(ctx: Ctx<'/count', { query: typeof Query }>) {
    for (let i = 1; i <= ctx.query.n; i++) yield { data: i, id: i };
  }

  @Sse('/sync')
  sync() {
    return ['a', 'b'];
  }

  @Sse('/async-handler')
  async asyncHandler(ctx: Ctx<'/async-handler'>) {
    await Bun.sleep(1);
    ctx.status(201).header('x-extra', '1');

    return (async function* () {
      yield 'later';
    })();
  }

  @Sse('/quiet', { keepAlive: 20 })
  async *quiet() {
    await Bun.sleep(70);
    yield 'finally';
  }

  @Sse('/forever', { keepAlive: false })
  async *forever(ctx: Ctx<'/forever'>) {
    try {
      for (let i = 0; ; i++) {
        yield { data: i };
        await Bun.sleep(10);
      }
    } finally {
      log.push(`forever closed (aborted=${ctx.signal.aborted})`);
    }
  }

  /** Parked in an await that honours ctx.signal: disconnect wakes it, and finally runs. */
  @Sse('/parked')
  async *parked(ctx: Ctx<'/parked'>) {
    try {
      yield 'ready';
      await new Promise((resolve) => ctx.signal.addEventListener('abort', resolve));
      yield 'never seen';
    } finally {
      log.push('parked closed');
    }
  }

  @Sse('/guarded')
  @UseGuards(DenyGuard)
  async *guarded() {
    log.push('guarded started');
    yield 'secret';
  }

  @Sse('/upper')
  @UseInterceptors(Upper)
  async *upper() {
    yield 'shout';
  }

  @Sse('/throws-early')
  throwsEarly(): AsyncIterable<unknown> {
    throw new ForbiddenException('before the stream');
  }

  @Sse('/throws-late')
  async *throwsLate() {
    yield 'one';
    throw new Error('mid-stream');
  }

  @Sse('/not-iterable')
  notIterable() {
    return 42 as unknown as AsyncIterable<unknown>;
  }

  @Sse('/resume')
  async *resume(ctx: Ctx<'/resume'>) {
    yield { data: 'resumed', id: Number(ctx.headers.get('last-event-id') ?? 0) + 1 };
  }

  @Get('/helper')
  helper(ctx: Ctx<'/helper'>) {
    return sse(
      ctx,
      (async function* () {
        yield { data: 'from a plain route', event: 'hi' };
      })(),
    );
  }

  @Sse('/head')
  head() {
    log.push('head handler ran');

    return ['x'];
  }

  /** A non-generator source (like events.on()): only return() releases it. */
  @Get('/closable')
  closable(ctx: Ctx<'/closable'>) {
    const iterator: AsyncIterator<unknown> = {
      next: () => new Promise(() => {}),
      return: async () => {
        log.push('closable returned');

        return { done: true, value: undefined };
      },
    };

    return sse(ctx, { [Symbol.asyncIterator]: () => iterator });
  }

  @Sse('/http-late')
  async *httpLate() {
    yield 'one';
    throw new ForbiddenException('too late for a status');
  }

  @Sse('/fields-only')
  async *fieldsOnly() {
    yield { retry: 1000 };
    yield { comment: 'hi' };
    yield { event: 'done' };
    yield { id: 1, name: 'x' }; // `name` isn't a message field: data
  }
}

@Module({ controllers: [EventsController], providers: [Upper] })
class AppModule implements ConfiguresMiddleware {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(async (_ctx: Context, next: Next) => {
        const res = await next();

        res.headers.set('x-mw', 'seen');

        return res;
      })
      .forRoutes(EventsController);
  }
}

let app: Application;
let base = '';
let unhandled: unknown[] = [];

beforeAll(async () => {
  app = await Bunavel.create(AppModule);
  app.onUnhandledError = (error) => unhandled.push(error);
  const server = await listenLocal(app);

  base = server.url.href.replace(/\/$/, '');
});
afterAll(() => app.close());

async function until(check: () => boolean, ms = 2000) {
  const end = Date.now() + ms;

  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');

    await Bun.sleep(5);
  }
}

const transports = [
  ['live', (path: string, init?: RequestInit) => fetch(`${base}${path}`, init)],
  ['app.handle', (path: string, init?: RequestInit) => app.handle(path, init)],
] as const;

describe.each(transports)('@Sse (%s)', (_, get) => {
  test('frames strings, multi-line data, JSON and full messages', async () => {
    const res = await get('/sse/basic');

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    expect(res.headers.get('x-mw')).toBe('seen');
    expect(await res.text()).toBe(
      ':\n\n' +
        'data: hello\n\n' +
        'data: two\ndata: lines\n\n' +
        'data: {"id":1,"name":"json"}\n\n' +
        'event: status\nid: 7\ndata: {"ok":true}\n\n' +
        ': note\nevent: custom-event\nretry: 5000\ndata: x\n\n',
    );
  });

  test('route schemas validate before streaming; retry is sent first', async () => {
    const res = await get('/sse/count?n=2');

    expect(await res.text()).toBe('retry: 2000\n\nid: 1\ndata: 1\n\nid: 2\ndata: 2\n\n');
    const bad = await get('/sse/count?n=9');

    expect(bad.status).toBe(400);
    expect(bad.headers.get('content-type')).toStartWith('application/json');
  });

  test('sync iterables and async handlers work; ctx status and headers apply', async () => {
    expect(await (await get('/sse/sync')).text()).toBe(':\n\ndata: a\n\ndata: b\n\n');
    const res = await get('/sse/async-handler');

    expect(res.status).toBe(201);
    expect(res.headers.get('x-extra')).toBe('1');
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(await res.text()).toBe(':\n\ndata: later\n\n');
  });

  test('keep-alive comments fill silences', async () => {
    const text = await (await get('/sse/quiet')).text();

    expect(text.startsWith(':\n\n: keep-alive\n\n: keep-alive\n\n')).toBe(true);
    expect(text.endsWith('data: finally\n\n')).toBe(true);
  });

  test('guards reject with a normal error response; the source never starts', async () => {
    log.length = 0;
    const res = await get('/sse/guarded');

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ statusCode: 403, message: 'nope' });
    expect(log).toEqual([]);
    const ok = await get('/sse/guarded', { headers: { 'x-allow': 'yes' } });

    expect(await ok.text()).toBe(':\n\ndata: secret\n\n');
  });

  test('interceptors receive the source and can transform it', async () => {
    expect(await (await get('/sse/upper')).text()).toBe(':\n\ndata: SHOUT\n\n');
  });

  test('errors before the stream go through filters; mid-stream errors end it and are reported', async () => {
    const early = await get('/sse/throws-early');

    expect(early.status).toBe(403);

    unhandled = [];
    const late = await get('/sse/throws-late');

    expect(late.status).toBe(200);
    expect(await late.text()).toBe(':\n\ndata: one\n\n');
    expect(unhandled).toHaveLength(1);
    expect((unhandled[0] as Error).message).toBe('mid-stream');

    unhandled = [];
    const bad = await get('/sse/not-iterable');

    expect(bad.status).toBe(500);
    expect((unhandled[0] as Error).message).toContain('async iterable');
  });

  test('Last-Event-ID reaches the handler', async () => {
    const res = await get('/sse/resume', { headers: { 'last-event-id': '41' } });

    expect(await res.text()).toBe(':\n\nid: 42\ndata: resumed\n\n');
  });

  test('sse() streams from a plain route', async () => {
    const res = await get('/sse/helper');

    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(await res.text()).toBe(':\n\nevent: hi\ndata: from a plain route\n\n');
  });

  test('cancelling the response stops the source (its finally runs)', async () => {
    log.length = 0;
    const res = await get('/sse/forever');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let seen = '';

    while (!seen.includes('data: 2')) seen += decoder.decode((await reader.read()).value);

    await reader.cancel();
    await until(() => log.length > 0);
    expect(log[0]).toStartWith('forever closed');
  });

  test('a source parked on ctx.signal wakes up on disconnect', async () => {
    log.length = 0;
    const controller = new AbortController();
    const res = await get('/sse/parked', { signal: controller.signal });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let seen = '';

    while (!seen.includes('ready')) seen += decoder.decode((await reader.read()).value);

    controller.abort();
    await reader.cancel().catch(() => {});
    await until(() => log.includes('parked closed'));
  });
});

describe('sse()', () => {
  test("turns off Bun's idle timeout for the request", () => {
    const calls: unknown[][] = [];
    const req = new Request('http://localhost/') as BunRequest;
    const server = {
      timeout: (...args: unknown[]) => calls.push(args),
    } as unknown as Server<unknown>;
    const res = sse({ req, server, _status: 0, _headers: undefined }, ['x']);

    expect(calls).toEqual([[req, 0]]);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
  });

  test('the live server keeps a quiet stream open past idleTimeout', async () => {
    // With idleTimeout 1 s and keep-alives off, only server.timeout(req, 0) keeps this alive.
    @Controller()
    class Slow {
      @Sse('/slow', { keepAlive: false })
      async *slow() {
        await Bun.sleep(6000); // Bun checks idle sockets every ~4 s
        yield 'still here';
      }
    }
    @Module({ controllers: [Slow] })
    class M {}
    const a = await Bunavel.create(M);
    const server = await listenLocal(a, { idleTimeout: 1 });

    try {
      expect(await (await fetch(`${server.url.href}slow`)).text()).toBe(
        ':\n\ndata: still here\n\n',
      );
    } finally {
      await a.close();
    }
  }, 15_000);

  test('rejects strings and non-iterables', () => {
    const ctx = {
      req: new Request('http://localhost/') as BunRequest,
      server: { timeout() {} } as unknown as Server<unknown>,
      _status: 0,
      _headers: undefined,
    };

    expect(() => sse(ctx, 'abc' as unknown as Iterable<unknown>)).toThrow('async iterable');
    expect(() => sse(ctx, {} as unknown as Iterable<unknown>)).toThrow('async iterable');
  });
});

describe('formatSse()', () => {
  test('frames each kind of value', () => {
    expect(formatSse('a\r\nb\rc')).toBe('data: a\ndata: b\ndata: c\n\n');
    expect(formatSse(3)).toBe('data: 3\n\n');
    expect(formatSse('')).toBe('data: \n\n');
    expect(formatSse('a\rb')).toBe('data: a\ndata: b\n\n');
    expect(formatSse({ data: 'a\nb' })).toBe('data: a\ndata: b\n\n');
    expect(formatSse(['a\nb\rc'])).toBe('data: ["a\\nb\\rc"]\n\n');
    expect(formatSse({ data: { x: 'a\r\nb' } })).toBe('data: {"x":"a\\r\\nb"}\n\n');
    expect(formatSse(null)).toBe('data: null\n\n');
    expect(formatSse({ data: undefined, retry: 10 })).toBe('retry: 10\n\n');
    expect(formatSse({ data: 'x', comment: 'a\nb' })).toBe(': a\n: b\ndata: x\n\n');
  });

  test('event names and ids cannot carry line breaks', () => {
    expect(() => formatSse({ data: 1, event: 'a\nevent: b' })).toThrow('line breaks');
    expect(() => formatSse({ data: 1, id: 'a\rb' })).toThrow('line breaks');
    expect(() => formatSse({ data: 1, retry: -1 })).toThrow('retry');
    expect(() => formatSse({ data: () => 1 })).toThrow("can't be sent");
  });

  test('invalid @Sse options fail at declaration', () => {
    expect(() => Sse('/x', { keepAlive: 0 })).not.toThrow(); // the decorator factory
    expect(() => {
      class C {
        @Sse('/x', { keepAlive: -5 })
        x() {
          return [];
        }
      }

      return C;
    }).toThrow('keepAlive');
    // setTimeout would clamp this to ~1 ms and flood the stream with keep-alives.
    expect(() => {
      class C {
        @Sse('/x', { keepAlive: 2 ** 31 })
        x() {
          return [];
        }
      }

      return C;
    }).toThrow('keepAlive');
  });
});

describe.each(transports)('@Sse review fixes (%s)', (_, get) => {
  test('HEAD answers headers only, without running the handler', async () => {
    log.length = 0;
    const res = await get('/sse/head', { method: 'HEAD' });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(await res.text()).toBe('');
    expect(log).toEqual([]);
  });

  test('HEAD on a plain route returning sse() closes a non-generator source', async () => {
    log.length = 0;
    const res = await get('/sse/closable', { method: 'HEAD' });

    expect(res.status).toBe(200);
    await until(() => log.includes('closable returned'));
  });

  test('objects made only of message fields are messages', async () => {
    expect(await (await get('/sse/fields-only')).text()).toBe(
      ':\n\nretry: 1000\n\n: hi\n\nevent: done\ndata:\n\ndata: {"id":1,"name":"x"}\n\n',
    );
  });

  test('an HttpException mid-stream ends the stream and is reported', async () => {
    unhandled = [];
    expect(await (await get('/sse/http-late')).text()).toBe(':\n\ndata: one\n\n');
    expect(unhandled).toHaveLength(1);
    expect(unhandled[0]).toBeInstanceOf(ForbiddenException);
  });
});

describe('SSE memory', () => {
  test('heap stays flat over many events (no per-event reactions on a long-lived promise)', async () => {
    const EVENTS = 60_000;
    const samples: number[] = [];

    @Controller()
    class Flood {
      @Sse('/flood', { keepAlive: 60_000 })
      async *flood() {
        const payload = 'y'.repeat(1000);

        for (let i = 1; i <= EVENTS; i++) {
          yield payload + i; // a fresh 1 KB string per event

          if (i % 20_000 === 0) {
            Bun.gc(true);
            samples.push(process.memoryUsage().heapUsed);
          }
        }
      }
    }
    @Module({ controllers: [Flood] })
    class M {}
    const a = await Bunavel.create(M);
    const server = await listenLocal(a);

    try {
      const res = await fetch(`${server.url.href}flood`);
      let bytes = 0;

      for await (const chunk of res.body!) bytes += chunk.byteLength;

      expect(bytes).toBeGreaterThan(EVENTS * 1000);
      // Retaining every event would add ~40 MB between the first and last sample.
      expect(samples).toHaveLength(3);
      expect(samples[2]! - samples[0]!).toBeLessThan(15 * 1024 * 1024);
    } finally {
      await a.close();
    }
  }, 30_000);
});

// Type-level checks (enforced by `bun run typecheck`).
export class SseTypeChecks {
  // @ts-expect-error an @Sse handler must return an iterable
  @Sse('/n')
  n() {
    return 42;
  }
  @Sse('/q', { query: Query })
  q(ctx: Ctx<'/q', { query: typeof Query }>) {
    const n: number = ctx.query.n;

    return [n];
  }
}
