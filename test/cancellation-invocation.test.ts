/**
 * A handler's own @Timeout aborts only its invocation: interceptors catch it and carry on in a
 * live call (a retry included, a non-cancellable transaction too). A lazy thenable runs once
 * when its next() aborts. Streamed handlers (an @Sse() source on a real server, a streamed
 * reply over TCP) run each step in their call.
 */
import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  Bunavel,
  callSignal,
  Controller,
  Get,
  inject,
  Injectable,
  Module,
  Scope,
  Sse,
  UseInterceptors,
  type Application,
  type Class,
  type Context,
  type Ctx,
  type Interceptor,
  type InterceptorNext,
} from 'bunavel';
import * as Drizzle from 'bunavel/drizzle';
import { MessagePattern } from 'bunavel/microservices';
import { ResilienceModule, Timeout } from 'bunavel/resilience';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { listenLocal } from './fixtures/listen';
import { closeAll, startTcp, tcpClient } from './fixtures/microservices-helpers';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});
afterAll(closeAll);

async function boot(controllers: Class[], imports: unknown[] = [], providers: Class[] = []) {
  @Module({
    imports: [ResilienceModule.forRoot({ logger: false }), ...(imports as Class[])],
    controllers,
    providers,
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  const errors: unknown[] = [];

  app.onUnhandledError = (error) => errors.push(error);

  return { app, errors };
}

/** Catches the handler's timeout and calls next() again. */
class RetryOnce implements Interceptor {
  async intercept(ctx: Context, next: InterceptorNext) {
    try {
      return await next();
    } catch {
      ctx.throwIfAborted(); // the call is live

      return await next();
    }
  }
}

test("an interceptor catches the handler's timeout and calls next() again: 200", async () => {
  let runs = 0;

  @Controller('/retry')
  @UseInterceptors(RetryOnce)
  class Retry {
    @Get('/')
    @Timeout(20)
    async handler() {
      if (++runs === 1) await Bun.sleep(60);

      return `run ${runs}`;
    }
  }
  const { app, errors } = await boot([Retry]);
  const res = await app.handle('/retry');

  expect(res.status).toBe(200);
  expect(await res.text()).toBe('run 2');
  await Bun.sleep(60);
  expect(errors).toEqual([]);
});

test('the same under a non-cancellable @Transactional inside a next({ signal }) attempt', async () => {
  class Deadline implements Interceptor {
    async intercept(ctx: Context, next: InterceptorNext) {
      try {
        return await next({ signal: AbortSignal.timeout(5_000) });
      } catch {
        return await next({ signal: AbortSignal.timeout(5_000) });
      }
    }
  }
  let runs = 0;

  @Controller('/nc')
  @UseInterceptors(Deadline)
  class NonCancellable {
    @Get('/')
    @Drizzle.Transactional({ cancellable: false })
    @Timeout(20)
    async handler() {
      if (++runs === 1) await Bun.sleep(60);

      return `run ${runs}`;
    }
  }
  const client = new Database(':memory:');
  const { app } = await boot(
    [NonCancellable],
    [Drizzle.DrizzleModule.forRoot({ drizzle, client })],
  );
  const res = await app.handle('/nc');

  expect(res.status).toBe(200);
  expect(await res.text()).toBe('run 2');
  await Bun.sleep(80);
});

/** A thenable that runs on every then() (as a query builder does). */
class Insert {
  static runs = 0;
  // oxlint-disable-next-line unicorn/no-thenable -- a thenable on purpose
  then(resolve: (value: string) => void) {
    Insert.runs++;
    setTimeout(() => resolve('inserted'), 40);
  }
}

test('a lazy thenable runs once when its next({ signal }) aborts', async () => {
  class Deadline implements Interceptor {
    intercept(_ctx: Context, next: InterceptorNext) {
      return next({ signal: AbortSignal.timeout(15) });
    }
  }
  @Controller('/insert')
  @UseInterceptors(Deadline)
  class Inserts {
    @Get('/')
    handler() {
      return new Insert() as unknown as Promise<string>;
    }
  }
  Insert.runs = 0;
  const { app } = await boot([Inserts]);

  expect((await app.handle('/insert')).status).toBe(503);
  await Bun.sleep(60);
  expect(Insert.runs).toBe(1);
});

test('a scope close() already ended gets no second warning when its cap passes', async () => {
  class Deadline implements Interceptor {
    intercept(_ctx: Context, next: InterceptorNext) {
      return next({ signal: AbortSignal.timeout(15) });
    }
  }
  @Injectable({ scope: Scope.REQUEST })
  class PerRequest {}
  @Controller('/hang')
  @UseInterceptors(Deadline)
  class Hang {
    private readonly per = inject(PerRequest); // a scoped route: its scope is held
    @Get('/')
    handler() {
      void this.per;

      return new Promise(() => {});
    }
  }
  const warn = spyOn(console, 'warn').mockImplementation(() => {});

  try {
    const { app } = await boot([Hang], [], [PerRequest]);

    app.shutdownTimeout = 60;
    expect((await app.handle('/hang')).status).toBe(503); // its cap: 60 ms
    app.shutdownTimeout = 1; // close() waits 1 ms, then ends the scope before the cap passes
    await app.close();
    apps.length = 0;
    await Bun.sleep(100); // past the cap
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
      expect.stringContaining('was still going when the app closed'),
    ]);
  } finally {
    warn.mockRestore();
  }
});

test('an @Sse() source on a real server runs in its call', async () => {
  const seen: Array<boolean> = [];

  @Controller('/sse')
  class Events {
    @Sse('/')
    async *events(_ctx: Ctx<'/'>) {
      for (let i = 0; i < 3; i++) {
        seen.push(callSignal() !== undefined);
        yield i;
        await Bun.sleep(5);
      }
    }
  }
  const { app } = await boot([Events]);
  const server = await listenLocal(app);
  const text = await (await fetch(`${server.url}sse`)).text();

  expect(text.match(/data: \d/g)).toHaveLength(3);
  expect(seen).toEqual([true, true, true]);
});

test('a streamed reply over TCP runs in its call', async () => {
  const seen: Array<boolean> = [];

  @Controller()
  class Streams {
    @MessagePattern('ticks')
    async *ticks() {
      for (let i = 0; i < 3; i++) {
        seen.push(callSignal() !== undefined);
        yield i;
        await Bun.sleep(5);
      }
    }
  }
  @Module({ controllers: [Streams] })
  class StreamsModule {}
  const { port } = await startTcp(StreamsModule);
  const client = tcpClient(port);
  const got: number[] = [];

  for await (const n of client.send<number>('ticks', null)) got.push(n);

  expect(got).toEqual([0, 1, 2]);
  expect(seen).toEqual([true, true, true]);
});
