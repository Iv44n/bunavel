/**
 * next({ signal }) covers that next() only: the attempt it starts aborts, the call doesn't.
 * And what an aborted next() leaves running: the request stays open (its RequestScope) until
 * it settles, and the errors it raises late are reported only when they are bugs.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  Bunavel,
  callSignal,
  Controller,
  Get,
  inject,
  Injectable,
  Module,
  NotFoundException,
  Scope,
  UseInterceptors,
  type Application,
  type Class,
  type Context,
  type Ctx,
  type Interceptor,
  type InterceptorNext,
  type OnRequestDestroy,
} from 'bunavel';
import { listenLocal } from './fixtures/listen';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function boot(controllers: Class[], providers: Class[] = []) {
  @Module({ controllers, providers })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  const errors: unknown[] = [];

  app.onUnhandledError = (error) => errors.push(error);

  return { app, errors };
}

class Deadline implements Interceptor {
  intercept(_ctx: Context, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(15) });
  }
}

describe('an aborted next({ signal }) aborts its attempt, not the call', () => {
  test('a retrying interceptor: the second next() runs, the first attempt saw its abort', async () => {
    const seen: Array<{ attempt: number; aborted: boolean; service: boolean }> = [];

    class RetryOnce implements Interceptor {
      async intercept(ctx: Context, next: InterceptorNext) {
        try {
          return await next({ signal: AbortSignal.timeout(15) });
        } catch {
          ctx.throwIfAborted(); // code after the catch isn't refused

          return await next({ signal: AbortSignal.timeout(1_000) });
        }
      }
    }
    let attempts = 0;

    @Controller('/retry')
    @UseInterceptors(RetryOnce)
    class Retry {
      @Get('/')
      async handler(ctx: Ctx<'/'>) {
        const attempt = ++attempts;

        if (attempt === 1) await Bun.sleep(40);

        seen.push({ attempt, aborted: ctx.signal.aborted, service: callSignal()!.aborted });

        return `attempt ${attempt}`;
      }
    }
    const { app, errors } = await boot([Retry]);
    const res = await app.handle('/retry');

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('attempt 2');
    await Bun.sleep(40);
    expect(seen).toEqual([
      { attempt: 2, aborted: false, service: false },
      { attempt: 1, aborted: true, service: true },
    ]);
    expect(errors).toEqual([]);
  });

  test('an already-aborted signal starts nothing and aborts nothing', async () => {
    class Skip implements Interceptor {
      async intercept(_ctx: Context, next: InterceptorNext) {
        await next({ signal: AbortSignal.abort() }).catch(() => undefined);

        return next();
      }
    }
    let runs = 0;

    @Controller('/skip')
    @UseInterceptors(Skip)
    class SkipRoute {
      @Get('/')
      handler(ctx: Ctx<'/'>) {
        runs++;

        return ctx.signal.aborted ? 'aborted' : 'fine';
      }
    }
    const { app, errors } = await boot([SkipRoute]);
    const res = await app.handle('/skip');

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('fine');
    expect(runs).toBe(1);
    expect(errors).toEqual([]);
  });

  test('an already-aborted signal passed straight through answers 503, not a logged 500', async () => {
    class Aborted implements Interceptor {
      intercept(_ctx: Context, next: InterceptorNext) {
        return next({ signal: AbortSignal.abort() });
      }
    }
    @Controller('/aborted')
    @UseInterceptors(Aborted)
    class AbortedRoute {
      @Get('/')
      handler() {
        return 'never';
      }
    }
    const { app, errors } = await boot([AbortedRoute]);

    expect((await app.handle('/aborted')).status).toBe(503);
    expect(errors).toEqual([]);
  });

  test('nested attempts: the inner one follows the outer one', async () => {
    let inner: AbortSignal | undefined;

    class Outer implements Interceptor {
      intercept(_ctx: Context, next: InterceptorNext) {
        return next({ signal: AbortSignal.timeout(15) });
      }
    }
    class Inner implements Interceptor {
      intercept(_ctx: Context, next: InterceptorNext) {
        return next({ signal: AbortSignal.timeout(5_000) });
      }
    }
    @Controller('/nested')
    @UseInterceptors(Outer, Inner)
    class Nested {
      @Get('/')
      async handler(ctx: Ctx<'/'>) {
        inner = ctx.signal;
        await Bun.sleep(40);

        return 'late';
      }
    }
    const { app, errors } = await boot([Nested]);

    expect((await app.handle('/nested')).status).toBe(503);
    expect(inner!.aborted).toBe(true);
    await Bun.sleep(40);
    expect(errors).toEqual([]);
  });
});

test('a client that goes away still aborts the attempt: the whole call is over', async () => {
  let signal: AbortSignal | undefined;

  class Long implements Interceptor {
    intercept(_ctx: Context, next: InterceptorNext) {
      return next({ signal: AbortSignal.timeout(5_000) });
    }
  }
  @Controller('/leave')
  @UseInterceptors(Long)
  class Leave {
    @Get('/')
    async handler(ctx: Ctx<'/'>) {
      signal = ctx.signal;
      await Bun.sleep(60);

      return 'late';
    }
  }
  const { app } = await boot([Leave]);
  const server = await listenLocal(app);
  const client = new AbortController();
  const pending = fetch(`${server.url}leave`, { signal: client.signal }).catch(() => 'gone');

  await Bun.sleep(20);
  client.abort();
  expect(await pending).toBe('gone');
  await Bun.sleep(10);
  expect(signal!.aborted).toBe(true);
  await Bun.sleep(60);
});

describe('what an aborted next() leaves running', () => {
  test('the RequestScope ends once the abandoned handler settles, not with the response', async () => {
    const log: string[] = [];

    @Injectable({ scope: Scope.REQUEST })
    class PerRequest implements OnRequestDestroy {
      destroyed = false;
      onRequestDestroy() {
        this.destroyed = true;
        log.push('scope ended');
      }
    }
    @Controller('/scoped')
    @UseInterceptors(Deadline)
    class Scoped {
      private readonly per = inject(PerRequest);
      @Get('/')
      async handler() {
        await Bun.sleep(40);
        log.push(this.per.destroyed ? 'handler ran on a dead scope' : 'handler done');

        return 'late';
      }
    }
    const { app, errors } = await boot([Scoped], [PerRequest]);

    expect((await app.handle('/scoped')).status).toBe(503);
    expect(log).toEqual([]); // the response didn't wait for the handler

    await Bun.sleep(60);
    expect(log).toEqual(['handler done', 'scope ended']);
    expect(errors).toEqual([]);
  });

  test("late HttpExceptions and errors caused by the abort aren't reported; other errors are", async () => {
    @Controller('/late')
    @UseInterceptors(Deadline)
    class Late {
      @Get('/http')
      async http() {
        await Bun.sleep(30);
        throw new NotFoundException('gone');
      }
      @Get('/caused')
      async caused(ctx: Ctx<'/caused'>) {
        const signal = ctx.signal;

        await new Promise((_, reject) =>
          signal.addEventListener('abort', () =>
            reject(new Error('upstream failed', { cause: signal.reason })),
          ),
        );
      }
      @Get('/bug')
      async bug() {
        await Bun.sleep(30);
        throw new Error('a real bug');
      }
    }
    const { app, errors } = await boot([Late]);

    expect((await app.handle('/late/http')).status).toBe(503);
    expect((await app.handle('/late/caused')).status).toBe(503);
    await Bun.sleep(40);
    expect(errors).toEqual([]);
    expect((await app.handle('/late/bug')).status).toBe(503);
    await Bun.sleep(40);
    expect(errors.map((e) => (e as Error).message)).toEqual(['a real bug']);
  });
});
