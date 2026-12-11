/**
 * Resilience and an aborted call: aborted calls aren't breaker failures, a retry (or its
 * backoff) doesn't go on once the call was aborted, a timed-out retry attempt is aborted
 * while the next one runs; and a @Subscription's steps run in their call.
 */
import { afterEach, expect, test } from 'bun:test';
import {
  Bunavel,
  callSignal,
  Controller,
  Get,
  inject,
  Injectable,
  Module,
  UseInterceptors,
  type Application,
  type Class,
  type Context,
  type Ctx,
  type Interceptor,
  type InterceptorNext,
} from 'bunavel';
import { GraphQLModule, Query, Resolver, Subscription } from 'bunavel/graphql';
import {
  CircuitBreaker,
  ResilienceModule,
  ResilienceService,
  Retry,
  Timeout,
} from 'bunavel/resilience';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function boot(controllers: Class[], providers: Class[] = [], imports: unknown[] = []) {
  @Module({
    imports: [ResilienceModule.forRoot({ logger: false }), ...(imports as Class[])],
    controllers,
    providers,
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);

  app.onUnhandledError = () => {}; // late errors of the abandoned work

  return app;
}

class Deadline implements Interceptor {
  intercept(_ctx: Context, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(15) });
  }
}

test("aborts aren't breaker failures; a genuine failure after the deadline is", async () => {
  @Injectable()
  class Upstream {
    @CircuitBreaker({ name: 'aborted', minimumCalls: 2, failureRateThreshold: 50 })
    async aborted() {
      // As a driver given the call's signal does: it rejects with the abort's reason.
      const signal = callSignal()!;

      await new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
    }
    @CircuitBreaker({ name: 'failing', minimumCalls: 2, failureRateThreshold: 50 })
    async failing() {
      await Bun.sleep(30);
      throw new Error('the dependency is down'); // lands after the deadline
    }
  }
  @Controller('/b')
  @UseInterceptors(Deadline)
  class B {
    private readonly upstream = inject(Upstream);
    @Get('/aborted')
    async aborted() {
      await this.upstream.aborted();
    }
    @Get('/failing')
    async failing() {
      await this.upstream.failing();
    }
  }
  const app = await boot([B], [Upstream]);
  const breakers = app.get(ResilienceService);

  for (let i = 0; i < 5; i++) expect((await app.handle('/b/aborted')).status).toBe(503);

  for (let i = 0; i < 3; i++) expect((await app.handle('/b/failing')).status).toBe(503);

  await Bun.sleep(40);
  expect(breakers.circuitBreaker('aborted')?.state).toBe('closed');
  expect(breakers.circuitBreaker('failing')?.state).toBe('open');
});

test('no retry starts once the call was aborted, during the backoff or on retryOnResult', async () => {
  let failing = 0;
  let empty = 0;

  @Injectable()
  class Upstream {
    @Retry({ attempts: 3, backoff: () => 40 })
    async fails() {
      failing++;
      throw new Error('down');
    }
    private readonly resilience = inject(ResilienceService);
    returnsEmpty() {
      // retryOnResult is a policy option.
      return this.resilience
        .create({ retry: { attempts: 3, backoff: () => 0, retryOnResult: () => true } })
        .execute(async () => {
          empty++;
          await Bun.sleep(25);

          return [];
        });
    }
  }
  @Controller('/r')
  @UseInterceptors(Deadline)
  class R {
    private readonly upstream = inject(Upstream);
    @Get('/fails')
    fails() {
      return this.upstream.fails();
    }
    @Get('/empty')
    empty() {
      return this.upstream.returnsEmpty();
    }
  }
  const app = await boot([R], [Upstream]);

  expect((await app.handle('/r/fails')).status).toBe(503);
  expect((await app.handle('/r/empty')).status).toBe(503);
  await Bun.sleep(120);
  expect(failing).toBe(1); // the backoff ended on the abort
  expect(empty).toBe(1);
});

test('a timed-out retry attempt is aborted while the next one runs', async () => {
  const seen: boolean[] = [];
  let attempts = 0;

  @Controller('/t')
  class T {
    @Get('/')
    @Retry({ attempts: 2, backoff: () => 0 })
    @Timeout(15)
    async handler(ctx: Ctx<'/'>) {
      if (++attempts === 1) {
        await Bun.sleep(40);
        seen.push(ctx.signal.aborted);

        return 'first';
      }

      return 'second';
    }
  }
  const app = await boot([T]);

  expect(await (await app.handle('/t')).text()).toBe('second');
  await Bun.sleep(50);
  expect(seen).toEqual([true]);
});

test("a @Subscription's generator steps run in its call", async () => {
  const seen: boolean[] = [];

  @Resolver()
  class Ticks {
    @Query(() => String)
    ping() {
      return 'pong';
    }
    @Subscription(() => Number)
    async *ticks() {
      for (let i = 0; i < 3; i++) {
        seen.push(callSignal() !== undefined);
        yield { ticks: i };
      }
    }
  }
  const app = await boot([], [Ticks], [GraphQLModule.forRoot()]);
  const res = await app.handle('/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ query: 'subscription { ticks }' }),
  });

  expect(await res.text()).toContain('"ticks":2');
  expect(seen).toEqual([true, true, true]);
});

test("a handler's @Timeout builds no attempt signal while nothing times out", async () => {
  @Controller('/fast')
  class Fast {
    @Get('/')
    @Retry({ attempts: 2, backoff: () => 0 })
    @Timeout(1_000)
    async handler() {
      return 'fast';
    }
  }
  const app = await boot([Fast]);

  await app.handle('/fast'); // warm up
  const Native = globalThis.AbortController;
  let built = 0;

  globalThis.AbortController = class extends Native {
    constructor() {
      super();
      built++;
    }
  };

  try {
    expect(await (await app.handle('/fast')).text()).toBe('fast');
  } finally {
    globalThis.AbortController = Native;
  }

  // The request's own (a resilient route reads ctx.signal as its attempts' parent); none for
  // the handler's invocation or its attempt.
  expect(built).toBeLessThanOrEqual(1);
});
