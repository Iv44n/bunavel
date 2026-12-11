/**
 * Work an abort left running keeps its request scope open until it settles, whatever left
 * it running (a resolver's interceptor, a @Timeout on the handler), and at most the app's
 * shutdownTimeout, after which the scope ends with a warning naming the route.
 */
import { afterEach, expect, spyOn, test } from 'bun:test';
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
  type Context,
  type Interceptor,
  type InterceptorNext,
  type OnRequestDestroy,
} from 'bunavel';
import { GqlExecutionContext, GraphQLModule, Query, Resolver } from 'bunavel/graphql';
import { ResilienceModule, Timeout } from 'bunavel/resilience';
import { gql } from './fixtures/graphql';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

const log: string[] = [];

@Injectable({ scope: Scope.REQUEST })
class PerRequest implements OnRequestDestroy {
  onRequestDestroy() {
    log.push('scope ended');
  }
}

class Deadline implements Interceptor {
  intercept(_ctx: Context, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(15) });
  }
}

@Controller('/held')
class Held {
  private readonly per = inject(PerRequest);
  @Get('/timeout')
  @Timeout(15)
  async timeout() {
    void this.per;
    await Bun.sleep(50);
    log.push('handler done');

    return 'late';
  }
  @Get('/hung')
  @UseInterceptors(Deadline)
  async hung() {
    void this.per;
    await Bun.sleep(300); // ignores the signal
    log.push('hung done');

    return 'late';
  }
}

@Resolver()
class Slow {
  private readonly per = inject(PerRequest);
  @Query(() => String)
  @UseInterceptors(Deadline)
  async slow(_ctx: GqlExecutionContext) {
    void this.per;
    await Bun.sleep(50);
    log.push('resolver done');

    return 'late';
  }
}

async function boot() {
  @Module({
    imports: [GraphQLModule.forRoot(), ResilienceModule.forRoot({ logger: false })],
    controllers: [Held],
    providers: [PerRequest, Slow],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);

  return app;
}

test('a @Timeout on the handler holds the scope until the handler settles', async () => {
  log.length = 0;
  const app = await boot();

  expect((await app.handle('/held/timeout')).status).toBe(504);
  expect(log).toEqual([]);
  await Bun.sleep(80);
  expect(log).toEqual(['handler done', 'scope ended']);
});

test("a resolver's aborted next() holds the HTTP request's scope", async () => {
  log.length = 0;
  const app = await boot();
  const { body } = await gql(app, '{ slow }');

  expect(body.errors?.[0]?.extensions.code).toBe('SERVICE_UNAVAILABLE');
  expect(log).toEqual([]);
  await Bun.sleep(80);
  expect(log).toEqual(['resolver done', 'scope ended']);
});

test('the hold is capped by shutdownTimeout: the scope then ends with a warning', async () => {
  log.length = 0;
  const warn = spyOn(console, 'warn').mockImplementation(() => {});

  try {
    const app = await boot();

    app.shutdownTimeout = 40;
    expect((await app.handle('/held/hung')).status).toBe(503);
    await Bun.sleep(100);
    expect(log).toEqual(['scope ended']);
    expect(String(warn.mock.calls[0]?.[0])).toContain('GET /held/hung: work an abort left running');
  } finally {
    warn.mockRestore();
  }
});
