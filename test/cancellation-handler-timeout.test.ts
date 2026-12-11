/**
 * Which @Timeout counts as the handler's, and what it holds: the one on the handler under a
 * non-cancellable @Transactional, behind a decorated override, from a class-level layer; not
 * a service's TimeoutError passing through. A thenable attempt is held like a promise, and
 * close() ends held scopes even with no time to wait.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  Bunavel,
  Controller,
  Get,
  inject,
  Injectable,
  Module,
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
import * as Drizzle from 'bunavel/drizzle';
import { ResilienceModule, Retry, Timeout } from 'bunavel/resilience';
import { drizzle } from 'drizzle-orm/bun-sqlite';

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
  const errors: unknown[] = [];

  app.onUnhandledError = (error) => errors.push(error);

  return { app, errors };
}

const log: string[] = [];

@Injectable({ scope: Scope.REQUEST })
class PerRequest implements OnRequestDestroy {
  onRequestDestroy() {
    log.push('scope ended');
  }
}

describe('the handler’s own @Timeout', () => {
  test('under @Transactional({ cancellable: false }): it holds the call, and stops nothing', async () => {
    let signal: AbortSignal | undefined;

    @Controller('/nc')
    class NonCancellable {
      private readonly per = inject(PerRequest);
      @Get('/')
      @Drizzle.Transactional({ cancellable: false })
      @Timeout(20)
      async handler(ctx: Ctx<'/'>) {
        void this.per;
        signal = ctx.signal;
        await Bun.sleep(60);
        log.push('handler done');

        return 'late';
      }
    }
    log.length = 0;
    const client = new Database(':memory:');
    const { app } = await boot(
      [NonCancellable],
      [PerRequest],
      [Drizzle.DrizzleModule.forRoot({ drizzle, client })],
    );

    expect((await app.handle('/nc')).status).toBe(504);
    expect(signal!.aborted).toBe(false); // run outside the call: its work isn't stopped
    expect(log).toEqual([]);
    await Bun.sleep(80);
    expect(log).toEqual(['handler done', 'scope ended']);
  });

  test('behind a decorated override, and from a class-level layer', async () => {
    const signals: Record<string, AbortSignal> = {};

    class Base {
      @Timeout(20)
      async h(ctx: Ctx<'/'>) {
        signals.base = ctx.signal;
        await Bun.sleep(60);

        return 'late';
      }
    }
    @Controller('/override')
    class Override extends Base {
      @Get('/')
      @Retry({ attempts: 1 })
      override h(ctx: Ctx<'/'>) {
        return super.h(ctx);
      }
    }
    class PlainBase {
      async h(ctx: Ctx<'/'>) {
        signals.layered = ctx.signal;
        await Bun.sleep(60);

        return 'late';
      }
    }
    @Controller('/layered')
    @Timeout(20)
    class Layered extends PlainBase {
      @Get('/')
      @Retry({ attempts: 1 })
      override h(ctx: Ctx<'/'>) {
        return super.h(ctx);
      }
    }
    const { app } = await boot([Override, Layered]);

    expect((await app.handle('/override')).status).toBe(504);
    expect(signals.base!.aborted).toBe(true);
    expect((await app.handle('/layered')).status).toBe(504);
    expect(signals.layered!.aborted).toBe(true);
    await Bun.sleep(60);
  });

  test("a service's TimeoutError passing through doesn't abort the call", async () => {
    @Injectable()
    class Upstream {
      @Timeout(15)
      async load() {
        await Bun.sleep(60);
      }
    }
    let signal: AbortSignal | undefined;

    @Controller('/through')
    class Through {
      private readonly upstream = inject(Upstream);
      @Get('/')
      @Timeout('5s')
      async handler(ctx: Ctx<'/'>) {
        signal = ctx.signal;
        await this.upstream.load();
      }
    }
    const { app } = await boot([Through], [Upstream]);

    expect((await app.handle('/through')).status).toBe(504);
    expect(signal!.aborted).toBe(false);
    await Bun.sleep(60);
  });
});

/** A thenable that isn't a Promise (a query builder runs on then()). */
class QueryLike {
  // oxlint-disable-next-line unicorn/no-thenable -- a thenable on purpose
  then(resolve: (value: string) => void) {
    setTimeout(() => {
      log.push('thenable done');
      resolve('late');
    }, 60);
  }
}

test('a thenable attempt that isn’t a Promise is held like one', async () => {
  @Controller('/thenable')
  class Thenable {
    private readonly per = inject(PerRequest);
    @Get('/')
    @Timeout(15)
    handler() {
      void this.per;

      return new QueryLike() as unknown as Promise<string>;
    }
  }
  log.length = 0;
  const { app } = await boot([Thenable], [PerRequest]);

  expect((await app.handle('/thenable')).status).toBe(504);
  expect(log).toEqual([]);
  await Bun.sleep(80);
  expect(log).toEqual(['thenable done', 'scope ended']);
});

test('close() with shutdownTimeout 0 ends held scopes at once instead of leaving them', async () => {
  class Deadline implements Interceptor {
    intercept(_ctx: Context, next: InterceptorNext) {
      return next({ signal: AbortSignal.timeout(15) });
    }
  }
  @Controller('/hung')
  class Hung {
    private readonly per = inject(PerRequest);
    @Get('/')
    @UseInterceptors(Deadline)
    async handler() {
      void this.per;
      await Bun.sleep(200);
      log.push('hung done');
    }
  }
  log.length = 0;
  const warn = spyOn(console, 'warn').mockImplementation(() => {});

  try {
    const { app } = await boot([Hung], [PerRequest]);

    app.shutdownTimeout = 0;
    expect((await app.handle('/hung')).status).toBe(503);
    await app.close();
    apps.length = 0;
    expect(log).toEqual(['scope ended']);
    expect(String(warn.mock.calls[0]?.[0])).toContain('was still going when the app closed');
  } finally {
    warn.mockRestore();
  }
});
