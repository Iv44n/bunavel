import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  CancelOnDisconnect,
  Controller,
  Get,
  Module,
  Sse,
  UseInterceptors,
  type Application,
  type Class,
  type Context,
  type Ctx,
  type Interceptor,
  type InterceptorNext,
} from 'bunavel';
import { listenLocal } from './fixtures/listen';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function boot(controllers: Class[]) {
  @Module({ controllers })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  const errors: unknown[] = [];

  app.onUnhandledError = (error) => errors.push(error);

  return { app, errors };
}

class Deadline implements Interceptor {
  constructor(private readonly ms: number) {}
  intercept(_ctx: Context, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(this.ms) });
  }
}

describe('after-steps on abort', () => {
  test('inner interceptors finish in the background: finally runs, value dropped, error logged', async () => {
    const log: string[] = [];

    class Outer implements Interceptor {
      async intercept(_ctx: Context, next: InterceptorNext) {
        try {
          return await next();
        } catch (error) {
          log.push(`outer saw ${(error as DOMException).name}`);
          throw error;
        }
      }
    }
    class Inner implements Interceptor {
      async intercept(_ctx: Context, next: InterceptorNext) {
        try {
          const value = await next();

          log.push('inner mapped');

          if (value === 'boom') throw new Error('inner failed late');

          return { mapped: value };
        } finally {
          log.push('inner finally');
        }
      }
    }
    @Controller('/bg')
    @UseInterceptors(Outer, new Deadline(15), Inner)
    class Bg {
      @Get('/:what')
      async handler(ctx: Ctx<'/:what'>) {
        await Bun.sleep(50);
        log.push('handler done');

        return ctx.params.what;
      }
    }
    const { app, errors } = await boot([Bg]);
    const res = await app.handle('/bg/fine');

    expect(res.status).toBe(503);
    expect(log).toEqual(['outer saw TimeoutError']);
    await Bun.sleep(60);
    expect(log).toEqual([
      'outer saw TimeoutError',
      'handler done',
      'inner mapped',
      'inner finally',
    ]);
    expect(errors).toEqual([]);

    log.length = 0;
    expect((await app.handle('/bg/boom')).status).toBe(503);
    await Bun.sleep(60);
    expect(log).toContain('inner finally');
    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe('inner failed late');
  });

  /** A client leaves mid-request: what the logging interceptor saw, early and in the end. */
  const leaving = async (mode: 'default' | 'route' | 'app' | 'route-off') => {
    const log: string[] = [];
    let handlerSignal: AbortSignal | undefined;

    class Logging implements Interceptor {
      async intercept(_ctx: Context, next: InterceptorNext) {
        const started = performance.now();

        try {
          return await next();
        } finally {
          log.push(Math.round(performance.now() - started) < 60 ? 'short' : 'long');
        }
      }
    }

    const slow = async (ctx: Ctx<'/'>) => {
      handlerSignal = ctx.signal;
      await Bun.sleep(120);

      return 'late';
    };

    @Controller('/leave')
    @UseInterceptors(Logging)
    class Plain {
      @Get('/')
      handler(ctx: Ctx<'/'>) {
        return slow(ctx);
      }
    }
    @Controller('/leave')
    @UseInterceptors(Logging)
    @CancelOnDisconnect(mode === 'route')
    class Marked {
      @Get('/')
      handler(ctx: Ctx<'/'>) {
        return slow(ctx);
      }
    }
    const marked = mode === 'route' || mode === 'route-off';
    const { app, errors } = await boot([marked ? Marked : Plain]);

    if (mode === 'app' || mode === 'route-off') app.cancelOnDisconnect();

    const server = await listenLocal(app);
    const client = new AbortController();
    const pending = fetch(`${server.url}leave`, { signal: client.signal }).catch(() => 'gone');

    await Bun.sleep(20);
    client.abort();
    expect(await pending).toBe('gone');
    await Bun.sleep(20);
    const early = [...log];

    expect(handlerSignal!.aborted).toBe(true); // read before the abort: it still follows it
    await Bun.sleep(120);
    expect(errors).toEqual([]);

    return { early, all: log };
  };

  test('by default nothing listens: the chain finishes, the handler stops at its next checkpoint', async () => {
    expect(await leaving('default')).toEqual({ early: [], all: ['long'] });
  });

  test('@CancelOnDisconnect(): the outermost next() rejects at once when the client leaves', async () => {
    expect(await leaving('route')).toEqual({ early: ['short'], all: ['short'] });
  });

  test('app.cancelOnDisconnect() sets the default; a controller can turn it off', async () => {
    expect(await leaving('app')).toEqual({ early: ['short'], all: ['short'] });
    expect(await leaving('route-off')).toEqual({ early: [], all: ['long'] });
  });
});

describe('late results', () => {
  test('a handler finishing around its timeout answers once, in-process (500 runs)', async () => {
    @Controller('/race')
    class Race {
      @Get('/:ms')
      @UseInterceptors(new Deadline(3))
      async handler(ctx: Ctx<'/:ms'>) {
        await Bun.sleep(Number(ctx.params.ms));
        ctx.header('x-late', 'yes');

        return { ms: ctx.params.ms };
      }
    }
    const { app, errors } = await boot([Race]);
    const seen = { ok: 0, aborted: 0 };

    for (let i = 0; i < 500; i++) {
      const ms = i % 7;
      const res = await app.handle(`/race/${ms}`);

      if (res.status === 200) {
        seen.ok++;
        expect(await res.json()).toEqual({ ms: String(ms) });
        expect(res.headers.get('x-late')).toBe('yes');
      } else {
        seen.aborted++;
        expect(res.status).toBe(503);
        expect(res.headers.get('x-late')).toBeNull();
      }
    }

    await Bun.sleep(20);
    expect(seen.ok).toBeGreaterThan(0);
    expect(seen.aborted).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  test('timeouts and client aborts racing the handler over a socket (300 runs)', async () => {
    @Controller('/net')
    class Net {
      @Get('/:ms')
      @UseInterceptors(new Deadline(4))
      async handler(ctx: Ctx<'/:ms'>) {
        await Bun.sleep(Number(ctx.params.ms));

        return 'x'.repeat(2048);
      }
    }
    const { app, errors } = await boot([Net]);
    const server = await listenLocal(app);
    const statuses = new Map<number | string, number>();
    const runs = Array.from({ length: 300 }, async (_, i) => {
      const leave = i % 3 === 0 ? AbortSignal.timeout(i % 6) : undefined;

      try {
        const res = await fetch(`${server.url}net/${i % 9}`, { signal: leave });
        const body = await res.text();

        if (res.status === 200) expect(body.length).toBe(2048);

        statuses.set(res.status, (statuses.get(res.status) ?? 0) + 1);
      } catch {
        statuses.set('left', (statuses.get('left') ?? 0) + 1);
      }
    });

    await Promise.all(runs);
    await Bun.sleep(30);
    expect([...statuses.keys()].every((k) => k === 200 || k === 503 || k === 'left')).toBe(true);
    expect(errors).toEqual([]);
    // The server still answers.
    expect((await fetch(`${server.url}net/0`)).status).toBe(200);
  });
});

describe('streams', () => {
  test('on @Sse() an interceptor sees the start only; a leaving client stops the source', async () => {
    let intercepted = 0;
    let after = 0;
    let stopped = false;
    let sourceSignal: AbortSignal | undefined;

    class Count implements Interceptor {
      async intercept(_ctx: Context, next: InterceptorNext) {
        intercepted++;
        const value = await next();

        after++;

        return value;
      }
    }
    @Controller('/sse')
    class Events {
      @Sse('/')
      @UseInterceptors(Count)
      async *events(ctx: Ctx<'/'>) {
        sourceSignal = ctx.signal;

        try {
          for (let i = 0; ; i++) {
            yield { data: { i } };
            await Bun.sleep(5);
          }
        } finally {
          stopped = true;
        }
      }
    }
    const { app } = await boot([Events]);
    const server = await listenLocal(app);
    const client = new AbortController();
    const res = await fetch(`${server.url}sse`, { signal: client.signal });
    const reader = res.body!.getReader();
    let text = '';

    while ((text.match(/data:/g) ?? []).length < 5)
      text += new TextDecoder().decode((await reader.read()).value);

    client.abort();
    await Bun.sleep(40);
    expect(intercepted).toBe(1);
    expect(after).toBe(1);
    expect(stopped).toBe(true);
    expect(sourceSignal!.aborted).toBe(true);
  });
});
