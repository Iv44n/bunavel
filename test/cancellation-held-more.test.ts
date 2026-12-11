/**
 * More of what holds a request scope open: every attempt a @Timeout abandoned (under a
 * @Retry that then succeeded, or a @Fallback that answered), GraphQL's SSE and WebSocket
 * transports; and close() waiting for held scopes before the shutdown hooks.
 */
import { afterEach, expect, test } from 'bun:test';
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
  type OnApplicationShutdown,
  type OnRequestDestroy,
} from 'bunavel';
import { GqlExecutionContext, GraphQLModule, Query, Resolver } from 'bunavel/graphql';
import { Fallback, ResilienceModule, Retry, Timeout } from 'bunavel/resilience';
import { createClient } from 'graphql-ws';
import { listenLocal } from './fixtures/listen';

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

@Injectable()
class Hooks implements OnApplicationShutdown {
  onApplicationShutdown() {
    log.push('shutdown hook');
  }
}

class Deadline implements Interceptor {
  intercept(_ctx: Context, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(15) });
  }
}

let attempts = 0;

@Controller('/held')
class Held {
  private readonly per = inject(PerRequest);
  @Get('/retry')
  @Retry({ attempts: 2, backoff: () => 0 })
  @Timeout(15)
  async retry() {
    void this.per;

    if (++attempts === 1) {
      await Bun.sleep(60);
      log.push('first attempt done');
    }

    return 'second';
  }
  @Get('/fallback')
  @Fallback(() => 'fallback')
  @Timeout(15)
  async fallback() {
    void this.per;
    await Bun.sleep(60);
    log.push('attempt done');

    return 'late';
  }
  @Get('/deadline')
  @UseInterceptors(Deadline)
  async deadline() {
    void this.per;
    await Bun.sleep(60);
    log.push('handler done');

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
    await Bun.sleep(60);
    log.push('resolver done');

    return 'late';
  }
}

async function boot() {
  @Module({
    imports: [
      GraphQLModule.forRoot({ subscriptions: {} }),
      ResilienceModule.forRoot({ logger: false }),
    ],
    controllers: [Held],
    providers: [PerRequest, Hooks, Slow],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);

  return app;
}

test('a timed-out attempt under a @Retry that then succeeded holds the scope', async () => {
  log.length = 0;
  attempts = 0;
  const app = await boot();
  const res = await app.handle('/held/retry');

  expect(await res.text()).toBe('second');
  expect(log).toEqual([]);
  await Bun.sleep(80);
  expect(log).toEqual(['first attempt done', 'scope ended']);
});

test('a timed-out attempt a @Fallback answered for holds the scope', async () => {
  log.length = 0;
  const app = await boot();

  expect(await (await app.handle('/held/fallback')).text()).toBe('fallback');
  expect(log).toEqual([]);
  await Bun.sleep(80);
  expect(log).toEqual(['attempt done', 'scope ended']);
});

test('close() waits for held scopes before the shutdown hooks', async () => {
  log.length = 0;
  const app = await boot();

  expect((await app.handle('/held/deadline')).status).toBe(503);
  await app.close();
  apps.length = 0;
  expect(log).toEqual(['handler done', 'scope ended', 'shutdown hook']);
});

test("GraphQL over SSE: the scope ends once the aborted resolver's work settles", async () => {
  log.length = 0;
  const app = await boot();
  const res = await app.handle('/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ query: '{ slow }' }),
  });

  expect(await res.text()).toContain('SERVICE_UNAVAILABLE');
  expect(log).toEqual([]);
  await Bun.sleep(80);
  expect(log).toEqual(['resolver done', 'scope ended']);
});

test("GraphQL over WebSocket: the connection's scope waits for it too", async () => {
  log.length = 0;
  const app = await boot();
  const server = await listenLocal(app);
  const client = createClient({
    url: `ws://${server.hostname}:${server.port}/graphql`,
    webSocketImpl: WebSocket,
    retryAttempts: 0,
    lazy: true,
  });
  const errors: unknown[] = [];

  await new Promise<void>((resolve) =>
    client.subscribe(
      { query: '{ slow }' },
      {
        next: (r) => void errors.push(...(r.errors ?? [])),
        error: (e) => {
          errors.push(e);
          resolve();
        },
        complete: resolve,
      },
    ),
  );
  await client.dispose(); // closes the connection while the resolver still runs
  await Bun.sleep(10);
  expect(errors).toHaveLength(1);
  expect(log).toEqual([]);
  await Bun.sleep(80);
  expect(log).toEqual(['resolver done', 'scope ended']);
});
