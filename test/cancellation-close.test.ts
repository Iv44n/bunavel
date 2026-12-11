/**
 * close() waits for held work wherever it lands: a GraphQL request without a scope of its
 * own over SSE and over graphql-ws, and a 404/mount chain run in a request scope (with the
 * app's shutdownTimeout, not the 30 s default cap).
 */
import { afterEach, expect, test } from 'bun:test';
import {
  Bunavel,
  inject,
  Injectable,
  Module,
  Scope,
  UseInterceptors,
  type Application,
  type Context,
  type Interceptor,
  type InterceptorNext,
  type Middleware,
  type Next,
  type OnApplicationShutdown,
} from 'bunavel';
import { GqlExecutionContext, GraphQLModule, Query, Resolver } from 'bunavel/graphql';
import { createClient } from 'graphql-ws';
import { listenLocal } from './fixtures/listen';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

const log: string[] = [];

@Injectable()
class Hooks implements OnApplicationShutdown {
  onApplicationShutdown() {
    log.push('shutdown hook');
  }
}

class Deadline implements Interceptor<GqlExecutionContext> {
  intercept(_ctx: GqlExecutionContext, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(15) });
  }
}

@Resolver()
class Slow {
  @Query(() => String, { nullable: true })
  @UseInterceptors(Deadline)
  async slow() {
    await Bun.sleep(60);
    log.push('resolver done');

    return 'late';
  }
}

async function gqlApp() {
  @Module({
    imports: [GraphQLModule.forRoot({ subscriptions: {} })],
    providers: [Hooks, Slow],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);

  return app;
}

test('GraphQL over SSE, no scope: close() waits for the aborted resolver', async () => {
  log.length = 0;
  const app = await gqlApp();
  const res = await app.handle('/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ query: '{ slow }' }),
  });

  expect(await res.text()).toContain('SERVICE_UNAVAILABLE');
  await app.close();
  apps.length = 0;
  expect(log).toEqual(['resolver done', 'shutdown hook']);
});

test('GraphQL over WebSocket, no scope: close() waits for the aborted resolver', async () => {
  log.length = 0;
  const app = await gqlApp();
  const server = await listenLocal(app);
  const client = createClient({
    url: `ws://${server.hostname}:${server.port}/graphql`,
    webSocketImpl: WebSocket,
    retryAttempts: 0,
    lazy: true,
  });

  await new Promise<void>((resolve) =>
    client.subscribe({ query: '{ slow }' }, { next: () => {}, error: resolve, complete: resolve }),
  );
  await client.dispose();
  await Bun.sleep(10); // the server saw the close
  await app.close();
  apps.length = 0;
  expect(log).toEqual(['resolver done', 'shutdown hook']);
});

test("a 404 chain's request scope uses the app's HeldScopes: close() waits for it", async () => {
  log.length = 0;
  @Injectable({ scope: Scope.REQUEST })
  class PerRequest {
    onRequestDestroy() {
      log.push('scope ended');
    }
  }
  class Holding implements Middleware {
    readonly per = inject(PerRequest); // a request-scoped middleware: the chain runs in a scope
    use(ctx: Context, next: Next) {
      // Work an abort left running, as an interceptor's next() holds it.
      ctx._callAbort().hold(Bun.sleep(60).then(() => void log.push('held done')));

      return next();
    }
  }
  @Module({ providers: [Hooks, PerRequest] })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  app.use(Holding);
  expect((await app.handle('/missing')).status).toBe(404);
  await app.close();
  apps.length = 0;
  expect(log).toEqual(['held done', 'scope ended', 'shutdown hook']);
});
